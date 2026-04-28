import "dotenv/config";
import express from "express";
import cors from "cors";
import path from "node:path";
import fs from "node:fs";
import { fileURLToPath } from "node:url";
import { load as loadHtml } from "cheerio";
import { createAiConfigStore } from "./lib/ai-config.js";
import { createCompanyResolver } from "./lib/company-resolver.js";
import {
  deleteCompanyLocation,
  deleteRentalCandidate,
  initializeDatabase,
  insertCandidate,
  insertCompanyLocation,
  listCompanyLocations,
  listRentalCandidates,
  updateRentalCandidateStatus
} from "./lib/db.js";
import { analyzeRentalCandidate } from "./lib/rental-analysis.js";
import { clipText, normalizeText } from "./lib/text.js";

const app = express();

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const PORT = Number(process.env.PORT || 3000);
const AMAP_WEB_KEY = process.env.AMAP_WEB_KEY || "";
const AMAP_JS_KEY = process.env.AMAP_JS_KEY || "";
const AMAP_SECURITY_JS_CODE = process.env.AMAP_SECURITY_JS_CODE || "";
const AI_SETTINGS_PATH = path.join(__dirname, "data", "ai-settings.json");
const RESOLVE_LOG_PATH = path.join(__dirname, "data", "resolve-company.log");
const DEFAULT_AI_CONFIG = {
  apiKey: process.env.MINIMAX_API_KEY || "",
  model: process.env.MINIMAX_MODEL || "abab6.5s-chat",
  baseUrl: process.env.MINIMAX_BASE_URL || "https://api.minimaxi.com/v1"
};
const aiConfigStore = createAiConfigStore({
  settingsPath: AI_SETTINGS_PATH,
  defaults: DEFAULT_AI_CONFIG
});

function appendResolveLog(traceId, stage, payload = {}) {
  const line = JSON.stringify({
    time: new Date().toISOString(),
    traceId,
    stage,
    payload
  });
  try {
    fs.appendFileSync(RESOLVE_LOG_PATH, `${line}\n`, "utf-8");
  } catch {
    // ignore logging failure
  }
  console.log(`[resolve-company][${traceId}] ${stage}`, payload);
}

function getResolveCache(key) {
  const item = companyResolveCache.get(key);
  if (!item) return null;
  if (Date.now() - item.ts > RESOLVE_CACHE_TTL_MS) {
    companyResolveCache.delete(key);
    return null;
  }
  return item.value;
}

function setResolveCache(key, value) {
  companyResolveCache.set(key, { ts: Date.now(), value });
}

async function fetchJsonWithTimeout(url, options = {}, timeoutMs = RESOLVE_HTTP_TIMEOUT_MS) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetch(url, { ...options, signal: controller.signal });
    const data = await response.json();
    return { response, data };
  } finally {
    clearTimeout(timer);
  }
}

aiConfigStore.load();

app.use(cors());
app.use(express.json({ limit: "2mb" }));
app.use(express.static(path.join(__dirname, "public")));

const db = initializeDatabase(path.join(__dirname, "data", "rental.sqlite"));
const FETCH_TIMEOUT_MS = 5000;
const RESOLVE_HTTP_TIMEOUT_MS = 3500;
const RESOLVE_CACHE_TTL_MS = 5 * 60 * 1000;
const companyResolveCache = new Map();
const companyResolver = createCompanyResolver({
  amapWebKey: AMAP_WEB_KEY,
  aiConfigStore,
  appendResolveLog,
  getResolveCache,
  setResolveCache,
  fetchJsonWithTimeout,
  resolveHttpTimeoutMs: RESOLVE_HTTP_TIMEOUT_MS
});

app.get("/api/public-config", (_req, res) => {
  res.json({
    amapJsKey: AMAP_JS_KEY,
    amapSecurityJsCode: AMAP_SECURITY_JS_CODE
  });
});

// 不再在启动时自动写入默认公司，避免用户删除后被重复回填。

function isLikelyBlockedContent(text) {
  const source = String(text || "").toLowerCase();
  if (!source) return false;
  const blockedSignals = [
    "访问受限",
    "验证码",
    "请完成验证",
    "forbidden",
    "access denied",
    "robot",
    "anti-crawl",
    "安全验证",
    "行为验证"
  ];
  return blockedSignals.some((signal) => source.includes(signal.toLowerCase()));
}

function extractTextFromHtml(html) {
  const $ = loadHtml(html);
  $("script, style, noscript, iframe, svg").remove();
  const title = normalizeText($("title").first().text());
  const h1 = normalizeText($("h1").first().text());
  const metaDescription = normalizeText(
    $('meta[name="description"]').attr("content") || $('meta[name="Description"]').attr("content")
  );

  const focusedSelectors = [
    ".title",
    ".zf_new_title",
    ".trl-item1",
    ".trl-item2",
    ".house-info",
    ".house-detail",
    ".fyms_con",
    ".peitao",
    ".rcont"
  ];
  const focusedText = focusedSelectors
    .map((selector) => normalizeText($(selector).first().text()))
    .filter(Boolean)
    .join("\n");

  const articleText = normalizeText($("main").text() || $("article").text());
  const bodyText = normalizeText($("body").text());
  const hasStructuredSummary = Boolean(title || h1 || metaDescription || focusedText);
  const fallbackText = hasStructuredSummary ? "" : clipText(articleText || bodyText, 1200);

  return clipText(
    [title, h1, metaDescription, focusedText, fallbackText].filter(Boolean).join("\n"),
    2500
  );
}

async function fetchListingTextByHttp(url) {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS);
  try {
    const response = await fetch(url, {
      method: "GET",
      redirect: "follow",
      signal: controller.signal,
      headers: {
        "User-Agent":
          "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124 Safari/537.36",
        Accept: "text/html,application/xhtml+xml"
      }
    });
    if (!response.ok) {
      throw new Error(`HTTP 抓取失败: ${response.status}`);
    }
    const html = await response.text();
    const text = extractTextFromHtml(html);
    if (!text) throw new Error("HTTP 抓取为空");
    if (isLikelyBlockedContent(text)) throw new Error("HTTP 抓取命中访问限制页");
    return { text, mode: "http" };
  } finally {
    clearTimeout(timeout);
  }
}

async function resolveListingText(url, trace = []) {
  try {
    trace.push({ stage: "fetch_http_start", message: "开始 HTTP 抓取网页正文" });
    const result = await fetchListingTextByHttp(url);
    trace.push({
      stage: "fetch_http_success",
      message: `HTTP 抓取成功，正文长度 ${result.text.length} 字符`
    });
    return result;
  } catch (httpError) {
    trace.push({
      stage: "fetch_http_failed",
      message: `HTTP 抓取失败：${String(httpError.message || httpError)}`
    });
    return {
      text: "",
      mode: "failed",
      error: `自动抓取失败：${String(httpError.message || httpError)}`
    };
  }
}

app.get("/api/rental/candidates", (req, res) => {
  res.json(listRentalCandidates(db));
});

app.get("/api/settings/ai", (req, res) => {
  const cfg = aiConfigStore.get();
  res.json({
    baseUrl: cfg.baseUrl,
    model: cfg.model,
    hasApiKey: Boolean(cfg.apiKey)
  });
});

app.post("/api/settings/ai", (req, res) => {
  const inputApiKey = String(req.body?.apiKey || "").trim();
  const model = String(req.body?.model || "").trim();
  const baseUrl = String(req.body?.baseUrl || "").trim();
  const current = aiConfigStore.get();
  const apiKey = inputApiKey || current.apiKey;
  if (!apiKey) return res.status(400).json({ error: "API Key 不能为空（当前也未配置）" });
  if (!model) return res.status(400).json({ error: "模型名称不能为空" });
  if (!/^https?:\/\//i.test(baseUrl)) {
    return res.status(400).json({ error: "Base URL 必须以 http:// 或 https:// 开头" });
  }
  aiConfigStore.save({ apiKey, model, baseUrl });
  const cfg = aiConfigStore.get();
  res.json({ ok: true, baseUrl: cfg.baseUrl, model: cfg.model, hasApiKey: Boolean(cfg.apiKey) });
});

app.post("/api/rental/analyze", async (req, res) => {
  try {
    const result = await analyzeRentalCandidate({
      payload: req.body || {},
      aiConfig: aiConfigStore.get(),
      resolveListingText,
      persistCandidate: async (candidate) => insertCandidate(db, candidate)
    });
    res.json(result.candidate);
  } catch (error) {
    res.status(error?.status || 500).json({
      error: error?.message || "AI 分析失败",
      detail: error?.detail || String(error),
      trace: error?.trace || []
    });
  }
});

app.post("/api/rental/analyze-stream", async (req, res) => {
  const send = (payload) => res.write(`${JSON.stringify(payload)}\n`);

  res.setHeader("Content-Type", "application/x-ndjson; charset=utf-8");
  res.setHeader("Cache-Control", "no-cache");
  res.setHeader("Connection", "keep-alive");

  try {
    send({ type: "start", message: "开始分析" });
    const result = await analyzeRentalCandidate({
      payload: req.body || {},
      aiConfig: aiConfigStore.get(),
      resolveListingText,
      persistCandidate: async (candidate) => insertCandidate(db, candidate),
      promptMode: "stream",
      onTrace: (item) => send({ type: "trace", ...item })
    });
    send({ type: "result", data: result.candidate });
    return res.end();
  } catch (error) {
    send({
      type: "error",
      error: error?.message || "AI 分析失败",
      detail: error?.detail || String(error),
      trace: error?.trace || []
    });
    return res.end();
  }
});

app.post("/api/rental/candidates", (req, res) => {
  try {
    const item = req.body || {};
    const id = insertCandidate(db, item);
    res.json({ id, ...item });
  } catch (error) {
    res.status(500).json({
      error: "保存房源失败",
      detail: String(error)
    });
  }
});

app.post("/api/company/resolve", async (req, res) => {
  const input = normalizeText(req.body?.input);
  if (!input) {
    return res.status(400).json({ error: "请提供公司信息文本" });
  }

  try {
    const result = await companyResolver.resolveCompany(input);
    return res.json(result);
  } catch (error) {
    if (error?.status) {
      return res.status(error.status).json({
        error: error.message || "公司信息解析失败",
        detail: error.detail || null
      });
    }
    res.status(500).json({
      error: "公司信息解析失败",
      detail: String(error)
    });
  }
});

app.post("/api/company/resolve-candidates", async (req, res) => {
  const input = normalizeText(req.body?.input);
  const traceId = `rc_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`;
  appendResolveLog(traceId, "request_received", { input });
  if (!input) {
    appendResolveLog(traceId, "request_invalid", { reason: "empty_input" });
    return res.status(400).json({ error: "请提供公司信息文本" });
  }
  try {
    appendResolveLog(traceId, "build_candidates_start", {});
    const result = await companyResolver.buildCompanyResolveCandidates(input, traceId);
    appendResolveLog(traceId, "build_candidates_success", {
      companyName: result.companyName,
      candidateCount: Array.isArray(result.candidates) ? result.candidates.length : 0,
      candidates: (result.candidates || []).map((c) => ({
        address: c.address,
        source: c.source,
        confidence: c.confidence
      }))
    });
    res.json({ ...result, traceId });
  } catch (error) {
    appendResolveLog(traceId, "build_candidates_failed", {
      error: String(error?.message || error),
      stack: String(error?.stack || "")
    });
    res.status(500).json({
      error: "公司信息解析失败",
      detail: String(error),
      traceId
    });
  }
});

app.get("/api/company/locations", (req, res) => {
  res.json(listCompanyLocations(db));
});

app.post("/api/company/locations", async (req, res) => {
  const name = normalizeText(req.body?.name);
  const address = normalizeText(req.body?.address);
  if (!name || !address) {
    return res.status(400).json({ error: "公司名称和地址不能为空" });
  }

  const finalAddress = await companyResolver.refineCompanyLocation(name, address);
  const result = insertCompanyLocation(db, name, finalAddress);
  res.json({ id: result.lastInsertRowid, name, address: finalAddress });
});

app.delete("/api/company/locations/:id", (req, res) => {
  const id = Number(req.params.id);
  if (!Number.isFinite(id)) {
    return res.status(400).json({ error: "无效 ID" });
  }
  deleteCompanyLocation(db, id);
  res.json({ ok: true });
});

app.patch("/api/rental/candidates/:id/status", (req, res) => {
  const id = Number(req.params.id);
  const { status } = req.body;
  const allowed = ["待筛选", "已联系", "已看房", "备选", "已排除"];

  if (!allowed.includes(status)) {
    return res.status(400).json({ error: "无效状态" });
  }

  updateRentalCandidateStatus(db, id, status);

  res.json({ ok: true });
});

app.delete("/api/rental/candidates/:id", (req, res) => {
  const id = Number(req.params.id);
  deleteRentalCandidate(db, id);
  res.json({ ok: true });
});

app.get("*", (req, res) => {
  res.sendFile(path.join(__dirname, "public", "index.html"));
});

app.listen(PORT, () => {
  console.log(`Rental Radar running at http://localhost:${PORT}`);
});
