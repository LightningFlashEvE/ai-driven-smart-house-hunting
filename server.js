import "dotenv/config";
import express from "express";
import cors from "cors";
import Database from "better-sqlite3";
import path from "node:path";
import fs from "node:fs";
import { fileURLToPath } from "node:url";
import { load as loadHtml } from "cheerio";
import { chromium } from "playwright";

const app = express();

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const PORT = Number(process.env.PORT || 3000);
const AMAP_WEB_KEY = process.env.AMAP_WEB_KEY || "cb886bebf84deb99c0feb9076b252398";
const AI_SETTINGS_PATH = path.join(__dirname, "data", "ai-settings.json");
const RESOLVE_LOG_PATH = path.join(__dirname, "data", "resolve-company.log");
const DEFAULT_AI_CONFIG = {
  apiKey: process.env.MINIMAX_API_KEY || "",
  model: process.env.MINIMAX_MODEL || "abab6.5s-chat",
  baseUrl: process.env.MINIMAX_BASE_URL || "https://api.minimaxi.com/v1"
};
let runtimeAiConfig = { ...DEFAULT_AI_CONFIG };

function loadAiConfig() {
  try {
    if (!fs.existsSync(AI_SETTINGS_PATH)) return;
    const parsed = JSON.parse(fs.readFileSync(AI_SETTINGS_PATH, "utf-8"));
    runtimeAiConfig = {
      apiKey: String(parsed?.apiKey || DEFAULT_AI_CONFIG.apiKey || "").trim(),
      model: String(parsed?.model || DEFAULT_AI_CONFIG.model || "abab6.5s-chat").trim(),
      baseUrl: String(parsed?.baseUrl || DEFAULT_AI_CONFIG.baseUrl || "https://api.minimaxi.com/v1").trim()
    };
  } catch (error) {
    console.warn("加载 AI 设置失败，将使用默认配置：", String(error));
  }
}

function saveAiConfig(config) {
  runtimeAiConfig = {
    apiKey: String(config?.apiKey || "").trim(),
    model: String(config?.model || "abab6.5s-chat").trim(),
    baseUrl: String(config?.baseUrl || "https://api.minimaxi.com/v1").trim().replace(/\/+$/, "")
  };
  fs.writeFileSync(AI_SETTINGS_PATH, JSON.stringify(runtimeAiConfig, null, 2), "utf-8");
}

function getAiConfig() {
  return {
    apiKey: String(runtimeAiConfig.apiKey || "").trim(),
    model: String(runtimeAiConfig.model || "abab6.5s-chat").trim(),
    baseUrl: String(runtimeAiConfig.baseUrl || "https://api.minimaxi.com/v1").trim().replace(/\/+$/, "")
  };
}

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

loadAiConfig();

app.use(cors());
app.use(express.json({ limit: "2mb" }));
app.use(express.static(path.join(__dirname, "public")));

const db = new Database(path.join(__dirname, "data", "rental.sqlite"));
const FETCH_TIMEOUT_MS = 5000;
const PLAYWRIGHT_TIMEOUT_MS = 9000;
const RESOLVE_HTTP_TIMEOUT_MS = 3500;
const RESOLVE_CACHE_TTL_MS = 5 * 60 * 1000;
const companyResolveCache = new Map();

db.exec(`
CREATE TABLE IF NOT EXISTS rental_candidates (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  source_url TEXT,
  raw_text TEXT,
  title TEXT,
  city TEXT,
  district TEXT,
  bizcircle TEXT,
  community TEXT,
  address TEXT,
  rent_monthly INTEGER,
  area_sqm REAL,
  layout TEXT,
  floor TEXT,
  orientation TEXT,
  deposit_rule TEXT,
  utilities_type TEXT,
  metro_station TEXT,
  metro_distance_text TEXT,
  has_elevator INTEGER,
  is_agency INTEGER,
  is_sublet INTEGER,
  risk_tags TEXT,
  good_tags TEXT,
  missing_info TEXT,
  score INTEGER,
  decision TEXT,
  analysis TEXT,
  status TEXT DEFAULT '待筛选',
  created_at TEXT DEFAULT CURRENT_TIMESTAMP,
  updated_at TEXT DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS company_locations (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL,
  address TEXT NOT NULL,
  created_at TEXT DEFAULT CURRENT_TIMESTAMP
);
`);

// 不再在启动时自动写入默认公司，避免用户删除后被重复回填。

function safeJsonParse(text) {
  try {
    return JSON.parse(text);
  } catch {
    const start = text.indexOf("{");
    if (start < 0) throw new Error("AI 返回内容不是 JSON");

    const endIndexes = [];
    for (let i = text.length - 1; i >= start; i -= 1) {
      if (text[i] === "}") endIndexes.push(i);
    }

    for (const end of endIndexes) {
      const candidate = text.slice(start, end + 1);
      try {
        return JSON.parse(candidate);
      } catch {
        // 继续尝试更短的 JSON 片段
      }
    }

    throw new Error("AI 返回内容不是合法 JSON");
  }
}

function insertCandidate(item) {
  const stmt = db.prepare(`
    INSERT INTO rental_candidates (
      source_url,
      raw_text,
      title,
      city,
      district,
      bizcircle,
      community,
      address,
      rent_monthly,
      area_sqm,
      layout,
      floor,
      orientation,
      deposit_rule,
      utilities_type,
      metro_station,
      metro_distance_text,
      has_elevator,
      is_agency,
      is_sublet,
      risk_tags,
      good_tags,
      missing_info,
      score,
      decision,
      analysis,
      status
    ) VALUES (
      @sourceUrl,
      @rawText,
      @title,
      @city,
      @district,
      @bizcircle,
      @community,
      @address,
      @rentMonthly,
      @areaSqm,
      @layout,
      @floor,
      @orientation,
      @depositRule,
      @utilitiesType,
      @metroStation,
      @metroDistanceText,
      @hasElevator,
      @isAgency,
      @isSublet,
      @riskTags,
      @goodTags,
      @missingInfo,
      @score,
      @decision,
      @analysis,
      @status
    )
  `);

  const result = stmt.run({
    sourceUrl: item.sourceUrl || null,
    rawText: item.rawText || "",
    title: item.title || "未命名房源",
    city: item.city || "深圳",
    district: item.district || null,
    bizcircle: item.bizcircle || null,
    community: item.community || null,
    address: item.address || null,
    rentMonthly: item.rentMonthly ?? null,
    areaSqm: item.areaSqm ?? null,
    layout: item.layout || null,
    floor: item.floor || null,
    orientation: item.orientation || null,
    depositRule: item.depositRule || null,
    utilitiesType: item.utilitiesType || null,
    metroStation: item.metroStation || null,
    metroDistanceText: item.metroDistanceText || null,
    hasElevator: item.hasElevator == null ? null : Number(Boolean(item.hasElevator)),
    isAgency: item.isAgency == null ? null : Number(Boolean(item.isAgency)),
    isSublet: item.isSublet == null ? null : Number(Boolean(item.isSublet)),
    riskTags: JSON.stringify(item.riskTags || []),
    goodTags: JSON.stringify(item.goodTags || []),
    missingInfo: JSON.stringify(item.missingInfo || []),
    score: item.score ?? 0,
    decision: item.decision || "谨慎",
    analysis: item.analysis || "",
    status: item.status || "待筛选"
  });

  return result.lastInsertRowid;
}

function normalizeCandidate(row) {
  return {
    id: row.id,
    sourceUrl: row.source_url,
    rawText: row.raw_text,
    title: row.title,
    city: row.city,
    district: row.district,
    bizcircle: row.bizcircle,
    community: row.community,
    address: row.address,
    rentMonthly: row.rent_monthly,
    areaSqm: row.area_sqm,
    layout: row.layout,
    floor: row.floor,
    orientation: row.orientation,
    depositRule: row.deposit_rule,
    utilitiesType: row.utilities_type,
    metroStation: row.metro_station,
    metroDistanceText: row.metro_distance_text,
    hasElevator: row.has_elevator == null ? null : Boolean(row.has_elevator),
    isAgency: row.is_agency == null ? null : Boolean(row.is_agency),
    isSublet: row.is_sublet == null ? null : Boolean(row.is_sublet),
    riskTags: JSON.parse(row.risk_tags || "[]"),
    goodTags: JSON.parse(row.good_tags || "[]"),
    missingInfo: JSON.parse(row.missing_info || "[]"),
    score: row.score,
    decision: row.decision,
    analysis: row.analysis,
    status: row.status,
    createdAt: row.created_at,
    updatedAt: row.updated_at
  };
}

function normalizeText(text) {
  return String(text || "")
    .replace(/\s+/g, " ")
    .trim();
}

function inferCompanyName(input) {
  const text = normalizeText(input);
  if (!text) return "未命名公司";
  const first = text
    .split(/[，,。；;、\n]/)
    .map((s) => s.trim())
    .find(Boolean);
  return first || text.slice(0, 24);
}

async function geocodeByAmap(address) {
  const query = normalizeText(address);
  if (!query || !AMAP_WEB_KEY) return null;
  const url = `https://restapi.amap.com/v3/geocode/geo?key=${encodeURIComponent(
    AMAP_WEB_KEY
  )}&city=深圳&address=${encodeURIComponent(query)}`;
  let data;
  try {
    ({ data } = await fetchJsonWithTimeout(url, {}, RESOLVE_HTTP_TIMEOUT_MS));
  } catch {
    return null;
  }
  if (String(data?.status) !== "1" || Number(data?.count || 0) < 1) return null;
  const geocode = data?.geocodes?.[0];
  if (!geocode) return null;
  return {
    preciseAddress: normalizeText(geocode.formatted_address) || query,
    district: normalizeText(geocode.district) || null,
    township: normalizeText(geocode.township) || null,
    adcode: normalizeText(geocode.adcode) || null,
    level: normalizeText(geocode.level) || null
  };
}

async function searchPoiByAmap(keyword) {
  const query = normalizeText(keyword);
  if (!query || !AMAP_WEB_KEY) return null;
  const url = `https://restapi.amap.com/v3/place/text?key=${encodeURIComponent(
    AMAP_WEB_KEY
  )}&city=深圳&citylimit=true&keywords=${encodeURIComponent(query)}&offset=5&page=1&extensions=base`;
  let data;
  try {
    ({ data } = await fetchJsonWithTimeout(url, {}, RESOLVE_HTTP_TIMEOUT_MS));
  } catch {
    return null;
  }
  if (String(data?.status) !== "1" || Number(data?.count || 0) < 1) return null;
  const pois = Array.isArray(data?.pois) ? data.pois : [];
  const poi = pois.find((p) => normalizeText(p?.name).includes(query) || query.includes(normalizeText(p?.name))) || pois[0];
  if (!poi) return null;
  const pname = normalizeText(poi.pname); // 省
  const cityname = normalizeText(poi.cityname); // 市
  const adname = normalizeText(poi.adname); // 区
  const road = normalizeText(poi.address); // 路/街道
  const name = normalizeText(poi.name); // POI 名
  const preciseAddress = [pname, cityname, adname, road, name].filter(Boolean).join("");
  return {
    preciseAddress,
    district: adname || null,
    township: road || null,
    adcode: normalizeText(poi.adcode) || null,
    level: "poi"
  };
}

async function searchPoiCandidatesByAmap(keyword, limit = 5) {
  const query = normalizeText(keyword);
  if (!query || !AMAP_WEB_KEY) return [];
  const url = `https://restapi.amap.com/v3/place/text?key=${encodeURIComponent(
    AMAP_WEB_KEY
  )}&city=深圳&citylimit=true&keywords=${encodeURIComponent(query)}&offset=${Math.max(
    1,
    Math.min(10, Number(limit) || 5)
  )}&page=1&extensions=base`;
  let data;
  try {
    ({ data } = await fetchJsonWithTimeout(url, {}, RESOLVE_HTTP_TIMEOUT_MS));
  } catch {
    return [];
  }
  if (String(data?.status) !== "1" || Number(data?.count || 0) < 1) return [];
  const pois = Array.isArray(data?.pois) ? data.pois : [];
  return pois.map((poi) => {
    const pname = normalizeText(poi.pname);
    const cityname = normalizeText(poi.cityname);
    const adname = normalizeText(poi.adname);
    const road = normalizeText(poi.address);
    const name = normalizeText(poi.name);
    const preciseAddress = [pname, cityname, adname, road, name].filter(Boolean).join("");
    return {
      preciseAddress,
      district: adname || null,
      township: road || null,
      adcode: normalizeText(poi.adcode) || null,
      level: "poi"
    };
  });
}

async function resolveByAmapCandidates(candidates = []) {
  const seen = new Set();
  for (const raw of candidates) {
    const query = normalizeText(raw);
    if (!query || seen.has(query)) continue;
    seen.add(query);
    const byGeo = await geocodeByAmap(query);
    if (byGeo) return { query, result: byGeo, mode: "geocode" };
    const byPoi = await searchPoiByAmap(query);
    if (byPoi) return { query, result: byPoi, mode: "poi" };
  }
  return null;
}

async function buildCompanyResolveCandidates(input, traceId = "") {
  const logStage = (stage, payload = {}) => {
    if (!traceId) return;
    appendResolveLog(traceId, stage, payload);
  };
  const companyName = inferCompanyName(input);
  const cacheKey = normalizeText(input).toLowerCase();
  const cached = getResolveCache(cacheKey);
  if (cached) {
    logStage("cache_hit", { cacheKey });
    return cached;
  }
  const list = [];
  const seen = new Set();
  const pushCandidate = (raw, source = "amap", confidence = "medium") => {
    const detailed = buildDetailedAddress([raw?.district, raw?.township, raw?.preciseAddress]) || raw?.preciseAddress;
    const address = normalizeText(detailed);
    if (!address || seen.has(address)) return;
    seen.add(address);
    list.push({
      address,
      district: raw?.district || null,
      bizcircle: raw?.township || null,
      source,
      confidence
    });
  };

  logStage("amap_geocode_input_start", { input });
  const [directGeo, directPois] = await Promise.all([
    geocodeByAmap(input),
    searchPoiCandidatesByAmap(input, 5)
  ]);
  if (directGeo) pushCandidate(directGeo, "amap_geocode", "high");
  logStage("amap_geocode_input_done", { hit: Boolean(directGeo) });
  logStage("amap_poi_input_start", { input });
  directPois.forEach((poi) => pushCandidate(poi, "amap_poi", "high"));
  logStage("amap_poi_input_done", { count: directPois.length });

  if (!list.length) {
    logStage("ai_struct_start", {});
    let ai = null;
    try {
      ai = await resolveCompanyByAi(input, getAiConfig());
    } catch (error) {
      logStage("ai_struct_failed", { error: String(error?.message || error) });
    }
    if (ai) {
    logStage("ai_struct_done", {
      companyName: ai.companyName,
      addressHint: ai.addressHint,
      candidateCount: (ai.addressCandidates || []).length
    });
    const aiQueries = [ai.addressHint, ...(ai.addressCandidates || []), `${ai.district || ""}${ai.bizcircle || ""}${ai.addressHint}`]
      .map((s) => normalizeText(s))
      .filter(Boolean);
    const aiQueryBatch = aiQueries.slice(0, 4);
    const aiResults = await Promise.all(
      aiQueryBatch.map(async (query) => {
        const [g, pois] = await Promise.all([geocodeByAmap(query), searchPoiCandidatesByAmap(query, 3)]);
        return { query, g, pois };
      })
    );
    aiResults.forEach(({ query, g, pois }) => {
      logStage("ai_query_result", { query, geocodeHit: Boolean(g), poiCount: pois.length });
      if (g) pushCandidate(g, "ai_geocode", "high");
      pois.forEach((poi) => pushCandidate(poi, "ai_poi", "high"));
    });
    }

    if (!list.length) {
      if (!ai) {
        logStage("fast_fallback_no_ai", { reason: "ai_failed_or_timeout" });
        list.push({
          address: normalizeText(input),
          district: null,
          bizcircle: null,
          source: "raw_fallback",
          confidence: "low"
        });
      }
    }

    if (!list.length) {
      logStage("web_fallback_start", {});
      const webHints = await fetchWebAddressHints(`${(ai?.companyName || companyName)} 深圳 地址`);
      logStage("web_fallback_hints", { count: webHints.length });
      let webAi = null;
      try {
        webAi = await refineAddressFromWebHints(input, webHints, getAiConfig());
      } catch (error) {
        logStage("web_refine_failed", { error: String(error?.message || error) });
      }
      const webQueries = [webAi?.addressHint, ...(webAi?.addressCandidates || [])]
        .map((s) => normalizeText(s))
        .filter(Boolean);
      const webQueryBatch = webQueries.slice(0, 3);
      const webResults = await Promise.all(
        webQueryBatch.map(async (query) => {
          const [g, pois] = await Promise.all([geocodeByAmap(query), searchPoiCandidatesByAmap(query, 2)]);
          return { query, g, pois };
        })
      );
      webResults.forEach(({ query, g, pois }) => {
        logStage("web_query_result", { query, geocodeHit: Boolean(g), poiCount: pois.length });
        if (g) pushCandidate(g, "web_geocode", "medium");
        pois.forEach((poi) => pushCandidate(poi, "web_poi", "medium"));
      });
    }
  }

  if (!list.length) {
    logStage("raw_fallback", { input });
    list.push({
      address: normalizeText(input),
      district: null,
      bizcircle: null,
      source: "raw_fallback",
      confidence: "low"
    });
  }

  const resolved = {
    companyName,
    candidates: list.slice(0, 5)
  };
  setResolveCache(cacheKey, resolved);
  return resolved;
}

async function fetchWebAddressHints(query) {
  const q = normalizeText(query);
  if (!q) return [];
  try {
    const url = `https://duckduckgo.com/html/?q=${encodeURIComponent(q)}`;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 3000);
    let response;
    try {
      response = await fetch(url, {
        headers: {
          "User-Agent":
            "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124 Safari/537.36"
        },
        signal: controller.signal
      });
    } finally {
      clearTimeout(timer);
    }
    const html = await response.text();
    const $ = loadHtml(html);
    const items = [];
    $(".result").each((_, el) => {
      if (items.length >= 6) return false;
      const title = normalizeText($(el).find(".result__a").text());
      const snippet = normalizeText($(el).find(".result__snippet").text());
      const href = normalizeText($(el).find(".result__a").attr("href"));
      if (title || snippet) items.push({ title, snippet, href });
      return undefined;
    });
    return items;
  } catch {
    return [];
  }
}

function buildDetailedAddress(parts = []) {
  const normalized = parts
    .map((v) => normalizeText(v))
    .filter(Boolean)
    .map((v) => v.replace(/^深圳市?/, ""));
  if (!normalized.length) return "";
  return `深圳市${normalized.join("")}`;
}

function isDetailedAddress(address) {
  const text = normalizeText(address);
  if (!text) return false;
  const hasDistrict = /区/.test(text);
  const hasRoadLike = /(街道|街|路|巷|号|大道|工业区|园区)/.test(text);
  return hasDistrict && hasRoadLike;
}

async function resolveCompanyByAi(input, aiConfig) {
  const { apiKey, model, baseUrl } = aiConfig;
  if (!apiKey) {
    const error = new Error("服务端缺少 MINIMAX_API_KEY，无法执行 AI 解析");
    error.status = 500;
    throw error;
  }
  const prompt = `
你是地址结构化助手。请从输入中提取公司名称和可用于地图定位的地址线索。

输入内容：
${input}

仅返回 JSON：
{
  "companyName": string,
  "addressHint": string,
  "addressCandidates": string[],
  "district": string | null,
  "bizcircle": string | null,
  "confidence": "high" | "medium" | "low"
}

规则：
1) companyName 优先提取公司全称；
2) addressHint 必须是适合地图地理编码的短地址；
3) 若地址不足，补全到“深圳+区+商圈”级别。
`;

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 3500);
  const response = await fetch(`${baseUrl}/chat/completions`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${apiKey}`,
      "Content-Type": "application/json"
    },
    body: JSON.stringify({
      model,
      messages: [
        { role: "system", content: "你只输出合法 JSON。" },
        { role: "user", content: prompt }
      ],
      temperature: 0.1
    }),
    signal: controller.signal
  }).finally(() => clearTimeout(timer));
  const data = await response.json();
  if (!response.ok) {
    const error = new Error("公司信息 AI 解析失败");
    error.status = 500;
    error.detail = data?.error?.message || data?.message || JSON.stringify(data);
    throw error;
  }
  const content = data?.choices?.[0]?.message?.content || data?.reply || "";
  const parsed = safeJsonParse(content);
  const companyName = normalizeText(parsed.companyName) || inferCompanyName(input);
  const addressHint = normalizeText(parsed.addressHint);
  if (!addressHint) {
    const error = new Error("AI 未提取到可定位地址，请补充更具体位置描述");
    error.status = 400;
    throw error;
  }
  return {
    companyName,
    addressHint,
    addressCandidates: Array.isArray(parsed.addressCandidates)
      ? parsed.addressCandidates.map((v) => normalizeText(v)).filter(Boolean).slice(0, 6)
      : [],
    district: parsed.district || null,
    bizcircle: parsed.bizcircle || null,
    confidence: parsed.confidence || "low"
  };
}

async function refineAddressFromWebHints(input, hints, aiConfig) {
  const { apiKey, model, baseUrl } = aiConfig;
  if (!apiKey || !Array.isArray(hints) || !hints.length) return null;
  const prompt = `
你是深圳地址纠错助手。根据用户输入和网页检索片段，提炼一个最可能可被地图定位的详细地址。

用户输入：
${input}

检索片段：
${hints
  .map(
    (h, idx) =>
      `${idx + 1}. 标题：${h.title || "-"}；摘要：${h.snippet || "-"}；链接：${h.href || "-"}`
  )
  .join("\n")}

仅返回 JSON：
{
  "addressHint": string,
  "addressCandidates": string[],
  "confidence": "high" | "medium" | "low"
}
`;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 2500);
  const response = await fetch(`${baseUrl}/chat/completions`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${apiKey}`,
      "Content-Type": "application/json"
    },
    body: JSON.stringify({
      model,
      messages: [
        { role: "system", content: "你只输出合法 JSON。" },
        { role: "user", content: prompt }
      ],
      temperature: 0.1
    }),
    signal: controller.signal
  }).finally(() => clearTimeout(timer));
  const data = await response.json();
  if (!response.ok) return null;
  const content = data?.choices?.[0]?.message?.content || data?.reply || "";
  const parsed = safeJsonParse(content);
  return {
    addressHint: normalizeText(parsed.addressHint),
    addressCandidates: Array.isArray(parsed.addressCandidates)
      ? parsed.addressCandidates.map((v) => normalizeText(v)).filter(Boolean).slice(0, 6)
      : [],
    confidence: parsed.confidence || "low"
  };
}

function clipText(text, maxLen = 8000) {
  if (!text) return "";
  return text.length > maxLen ? `${text.slice(0, maxLen)}...` : text;
}

function normalizeLayoutValue(value) {
  const text = String(value || "").replace(/\s+/g, "");
  if (!text) return null;
  if (
    /(^|[^三])1室|一室|单间|开间|studio|独卫/.test(text) &&
    !/2室|两室|二室/.test(text)
  ) {
    return "单房";
  }
  if (/2室1厅1卫|两室一厅一卫|二室一厅一卫/.test(text)) return "两室一厅一卫";
  if (/2室1卫|两室一卫|二室一卫/.test(text)) return "两室一卫";
  if (/2室|两室|二室/.test(text)) return "两室一卫";
  return value || null;
}

function inferLayoutFromText(...parts) {
  const merged = parts.map((p) => String(p || "")).join(" ").replace(/\s+/g, "");
  return normalizeLayoutValue(merged);
}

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
  const main = normalizeText($("main").text() || $("article").text() || $("body").text());
  return clipText([title, h1, main].filter(Boolean).join("\n"));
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

async function fetchListingTextByPlaywright(url) {
  const browser = await chromium.launch({ headless: true });
  try {
    const context = await browser.newContext({
      userAgent:
        "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124 Safari/537.36"
    });
    const page = await context.newPage();
    await page.goto(url, {
      waitUntil: "domcontentloaded",
      timeout: PLAYWRIGHT_TIMEOUT_MS
    });
    await page.waitForTimeout(1200);
    const text = normalizeText(await page.locator("body").innerText());
    if (!text) throw new Error("Playwright 抓取为空");
    if (isLikelyBlockedContent(text)) throw new Error("Playwright 抓取命中访问限制页");
    return { text: clipText(text), mode: "playwright" };
  } finally {
    await browser.close();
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
    try {
      trace.push({ stage: "fetch_playwright_start", message: "切换 Playwright 抓取" });
      const result = await fetchListingTextByPlaywright(url);
      trace.push({
        stage: "fetch_playwright_success",
        message: `Playwright 抓取成功，正文长度 ${result.text.length} 字符`
      });
      return result;
    } catch (pwError) {
      trace.push({
        stage: "fetch_playwright_failed",
        message: `Playwright 抓取失败：${String(pwError.message || pwError)}`
      });
      return {
        text: "",
        mode: "failed",
        error: `自动抓取失败：${String(httpError.message || httpError)}；Playwright 兜底失败：${String(
          pwError.message || pwError
        )}`
      };
    }
  }
}

app.get("/api/rental/candidates", (req, res) => {
  const rows = db.prepare("SELECT * FROM rental_candidates ORDER BY id DESC").all();
  res.json(rows.map(normalizeCandidate));
});

app.get("/api/settings/ai", (req, res) => {
  const cfg = getAiConfig();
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
  const current = getAiConfig();
  const apiKey = inputApiKey || current.apiKey;
  if (!apiKey) return res.status(400).json({ error: "API Key 不能为空（当前也未配置）" });
  if (!model) return res.status(400).json({ error: "模型名称不能为空" });
  if (!/^https?:\/\//i.test(baseUrl)) {
    return res.status(400).json({ error: "Base URL 必须以 http:// 或 https:// 开头" });
  }
  saveAiConfig({ apiKey, model, baseUrl });
  const cfg = getAiConfig();
  res.json({ ok: true, baseUrl: cfg.baseUrl, model: cfg.model, hasApiKey: Boolean(cfg.apiKey) });
});

app.post("/api/rental/analyze", async (req, res) => {
  const { url, rawText, targetAddress, save } = req.body;
  const trace = [{ stage: "request_received", message: "收到分析请求" }];
  const { apiKey, model, baseUrl } = getAiConfig();

  if (!url && !rawText) {
    return res.status(400).json({ error: "请至少提供房源链接或房源描述" });
  }

  if (!apiKey) {
    return res.status(500).json({
      error: "服务端缺少 MiniMax 配置：请在项目根目录 .env 中填写 MINIMAX_API_KEY"
    });
  }

  let sourceRawText = normalizeText(rawText);
  let extractionMeta = { mode: "manual", note: "使用用户手动输入文本" };
  trace.push({
    stage: "input_check",
    message: `输入检查：${url ? "含URL" : "无URL"}，手动文本${sourceRawText ? "已提供" : "未提供"}`
  });
  if (url) {
    const fetched = await resolveListingText(url, trace);
    if (fetched.mode === "failed") {
      extractionMeta = { mode: "failed", note: fetched.error };
      trace.push({
        stage: "fetch_fallback_failed",
        message: "自动抓取失败，等待手动文本补充"
      });
      if (!sourceRawText) {
        return res.status(400).json({
          error: "无法自动读取网页内容，请粘贴房源描述后再分析",
          detail: fetched.error,
          trace
        });
      }
    } else if (sourceRawText) {
      sourceRawText = clipText(`${sourceRawText}\n\n【网页抓取补充】\n${fetched.text}`);
      extractionMeta = { mode: fetched.mode, note: "已合并手动描述与网页抓取文本" };
      trace.push({ stage: "merge_text", message: "已合并手动描述与网页抓取文本" });
    } else {
      sourceRawText = fetched.text;
      extractionMeta = { mode: fetched.mode, note: "仅使用网页抓取文本" };
      trace.push({ stage: "use_fetched_text", message: "仅使用网页抓取文本" });
    }
  }

  const prompt = `
你是一个深圳租房信息结构化分析助手。

用户会提供房源链接和/或房源描述。你的任务是：
1. 提取结构化字段；
2. 识别租房风险；
3. 识别优点；
4. 给出 0-100 分；
5. 给出筛选决策。

目标通勤地址：
${targetAddress || "深圳市南山区文昌南街9号东部工业区A2栋202"}

房源链接：
${url || "无"}

房源原文：
${sourceRawText || "无"}

请只返回合法 JSON，不要 Markdown，不要解释，不要代码块。

JSON 字段如下：
{
  "title": string,
  "source": string | null,
  "sourceUrl": string | null,
  "city": "深圳",
  "district": string | null,
  "bizcircle": string | null,
  "community": string | null,
  "address": string | null,
  "rentMonthly": number | null,
  "areaSqm": number | null,
  "layout": "单房" | "两室一卫" | "两室一厅一卫" | string | null,
  "floor": string | null,
  "orientation": string | null,
  "depositRule": string | null,
  "utilitiesType": string | null,
  "metroStation": string | null,
  "metroDistanceText": string | null,
  "hasElevator": boolean | null,
  "isAgency": boolean | null,
  "isSublet": boolean | null,
  "riskTags": string[],
  "goodTags": string[],
  "missingInfo": string[],
  "score": number,
  "decision": "值得看" | "备选" | "谨慎" | "排除",
  "analysis": string
}

评分规则：
- 满分 100。
- 地址不清楚、租金不清楚、面积不清楚，score 不要超过 75。
- 出现隔断、无窗、暗房、转租、押二付一以上、中介费不明、服务费不明、合同主体不明，要扣分。
- 近地铁、有电梯、民水民电、采光好、房东直租、可月付、整租可以加分。
- 如果信息非常缺失，即使描述听起来不错，也要标记 missingInfo，并给“谨慎”。
- layout 字段优先输出标准值：单房、两室一卫、两室一厅一卫。
`;

  try {
    trace.push({
      stage: "llm_start",
      message: `调用模型 ${model}，输入文本 ${sourceRawText.length} 字符`
    });
    const response = await fetch(`${baseUrl}/chat/completions`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${apiKey}`,
        "Content-Type": "application/json"
      },
      body: JSON.stringify({
        model,
        messages: [
          { role: "system", content: "你只输出合法 JSON。" },
          { role: "user", content: prompt }
        ],
        temperature: 0.1
      })
    });

    const data = await response.json();
    if (!response.ok) {
      trace.push({ stage: "llm_failed", message: "模型调用失败" });
      return res.status(500).json({
        error: "AI 分析失败",
        detail: data?.error?.message || data?.message || JSON.stringify(data),
        trace
      });
    }
    trace.push({ stage: "llm_success", message: "模型返回成功，开始解析结构化结果" });
    const content = data?.choices?.[0]?.message?.content || data?.reply || "";
    const parsed = safeJsonParse(content);
    trace.push({ stage: "parse_success", message: "结构化 JSON 解析成功" });

    const candidate = {
      ...parsed,
      sourceUrl: url || parsed.sourceUrl || null,
      rawText: sourceRawText || "",
      layout:
        normalizeLayoutValue(parsed.layout) ||
        inferLayoutFromText(parsed.title, parsed.analysis, sourceRawText),
      extractionMeta,
      trace
    };

    if (save === false) {
      trace.push({ stage: "preview_ready", message: "分析完成，返回预览结果（未入库）" });
      return res.json(candidate);
    }

    const id = insertCandidate(candidate);
    trace.push({ stage: "saved", message: `分析结果已入库，ID=${id}` });
    res.json({ id, ...candidate });
  } catch (error) {
    trace.push({ stage: "analyze_exception", message: `分析异常：${String(error)}` });
    res.status(500).json({
      error: "AI 分析失败",
      detail: String(error),
      trace
    });
  }
});

app.post("/api/rental/analyze-stream", async (req, res) => {
  const { url, rawText, targetAddress, save } = req.body || {};
  const { apiKey, model, baseUrl } = getAiConfig();
  const trace = [];
  const send = (payload) => res.write(`${JSON.stringify(payload)}\n`);
  const pushTrace = (stage, message) => {
    const item = { stage, message };
    trace.push(item);
    send({ type: "trace", ...item });
  };

  res.setHeader("Content-Type", "application/x-ndjson; charset=utf-8");
  res.setHeader("Cache-Control", "no-cache");
  res.setHeader("Connection", "keep-alive");

  try {
    send({ type: "start", message: "开始分析" });
    pushTrace("request_received", "收到分析请求");
    if (!url && !rawText) {
      send({ type: "error", error: "请至少提供房源链接或房源描述", trace });
      return res.end();
    }
    if (!apiKey) {
      send({
        type: "error",
        error: "服务端缺少 MiniMax 配置：请在项目根目录 .env 中填写 MINIMAX_API_KEY",
        trace
      });
      return res.end();
    }

    let sourceRawText = normalizeText(rawText);
    let extractionMeta = { mode: "manual", note: "使用用户手动输入文本" };
    pushTrace(
      "input_check",
      `输入检查：${url ? "含URL" : "无URL"}，手动文本${sourceRawText ? "已提供" : "未提供"}`
    );

    if (url) {
      const fetched = await resolveListingText(url, trace);
      if (fetched.mode === "failed") {
        extractionMeta = { mode: "failed", note: fetched.error };
        pushTrace("fetch_fallback_failed", "自动抓取失败，等待手动文本补充");
        if (!sourceRawText) {
          send({
            type: "error",
            error: "无法自动读取网页内容，请粘贴房源描述后再分析",
            detail: fetched.error,
            trace
          });
          return res.end();
        }
      } else if (sourceRawText) {
        sourceRawText = clipText(`${sourceRawText}\n\n【网页抓取补充】\n${fetched.text}`);
        extractionMeta = { mode: fetched.mode, note: "已合并手动描述与网页抓取文本" };
        pushTrace("merge_text", "已合并手动描述与网页抓取文本");
      } else {
        sourceRawText = fetched.text;
        extractionMeta = { mode: fetched.mode, note: "仅使用网页抓取文本" };
        pushTrace("use_fetched_text", "仅使用网页抓取文本");
      }
    }

    const prompt = `
你是一个深圳租房信息结构化分析助手。
用户会提供房源链接和/或房源描述。你的任务是提取结构化字段并给出筛选建议。
目标通勤地址：${targetAddress || "深圳市南山区文昌南街9号东部工业区A2栋202"}
房源链接：${url || "无"}
房源原文：${sourceRawText || "无"}
请只返回合法 JSON，不要 Markdown，不要解释，不要代码块。
`;
    pushTrace("llm_start", `调用模型 ${model}，输入文本 ${sourceRawText.length} 字符`);
    const response = await fetch(`${baseUrl}/chat/completions`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${apiKey}`,
        "Content-Type": "application/json"
      },
      body: JSON.stringify({
        model,
        messages: [
          { role: "system", content: "你只输出合法 JSON。" },
          { role: "user", content: prompt }
        ],
        temperature: 0.1
      })
    });
    const data = await response.json();
    if (!response.ok) {
      pushTrace("llm_failed", "模型调用失败");
      send({
        type: "error",
        error: "AI 分析失败",
        detail: data?.error?.message || data?.message || JSON.stringify(data),
        trace
      });
      return res.end();
    }

    pushTrace("llm_success", "模型返回成功，开始解析结构化结果");
    const content = data?.choices?.[0]?.message?.content || data?.reply || "";
    const parsed = safeJsonParse(content);
    pushTrace("parse_success", "结构化 JSON 解析成功");

    const candidate = {
      ...parsed,
      sourceUrl: url || parsed.sourceUrl || null,
      rawText: sourceRawText || "",
      layout:
        normalizeLayoutValue(parsed.layout) ||
        inferLayoutFromText(parsed.title, parsed.analysis, sourceRawText),
      extractionMeta,
      trace
    };

    if (save === false) {
      pushTrace("preview_ready", "分析完成，返回预览结果（未入库）");
      send({ type: "result", data: candidate });
      return res.end();
    }
    const id = insertCandidate(candidate);
    pushTrace("saved", `分析结果已入库，ID=${id}`);
    send({ type: "result", data: { id, ...candidate } });
    return res.end();
  } catch (error) {
    pushTrace("analyze_exception", `分析异常：${String(error)}`);
    send({ type: "error", error: "AI 分析失败", detail: String(error), trace });
    return res.end();
  }
});

app.post("/api/rental/candidates", (req, res) => {
  try {
    const item = req.body || {};
    const id = insertCandidate(item);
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
  const trace = [];

  try {
    trace.push("尝试高德直接解析输入");
    const directResolved = await resolveByAmapCandidates([input]);
    if (directResolved) {
      const detailed = buildDetailedAddress([
        directResolved.result.district,
        directResolved.result.township,
        directResolved.result.preciseAddress
      ]);
      return res.json({
        companyName: inferCompanyName(input),
        addressHint: detailed || directResolved.result.preciseAddress,
        preciseAddress: detailed || directResolved.result.preciseAddress,
        district: directResolved.result.district,
        bizcircle: directResolved.result.township,
        confidence: "high",
        source: "amap_direct",
        trace
      });
    }

    trace.push("高德直解失败，尝试 AI 结构化地址");
    const ai = await resolveCompanyByAi(input, getAiConfig());
    const aiCandidates = [ai.addressHint, ...(ai.addressCandidates || []), `${ai.district || ""}${ai.bizcircle || ""}${ai.addressHint}`]
      .map((s) => normalizeText(s))
      .filter(Boolean);
    const aiResolved = await resolveByAmapCandidates(aiCandidates);
    if (aiResolved) {
      const detailed = buildDetailedAddress([
        aiResolved.result.district || ai.district,
        aiResolved.result.township || ai.bizcircle,
        aiResolved.result.preciseAddress || ai.addressHint
      ]);
      return res.json({
        companyName: ai.companyName,
        addressHint: detailed || aiResolved.result.preciseAddress || ai.addressHint,
        preciseAddress: detailed || aiResolved.result.preciseAddress || ai.addressHint,
        district: aiResolved.result.district || ai.district || null,
        bizcircle: aiResolved.result.township || ai.bizcircle || null,
        confidence: "high",
        source: "ai_fallback",
        trace
      });
    }

    trace.push("AI结构化 + 高德仍失败，尝试网页检索补充");
    const webHints = await fetchWebAddressHints(`${ai.companyName || inferCompanyName(input)} 深圳 地址`);
    const webAi = await refineAddressFromWebHints(input, webHints, getAiConfig());
    const webCandidates = [
      webAi?.addressHint,
      ...(webAi?.addressCandidates || [])
    ]
      .map((s) => normalizeText(s))
      .filter(Boolean);
    const webResolved = await resolveByAmapCandidates(webCandidates);
    if (!webResolved) {
      // 最终兜底：即使三段解析都失败，也返回可用地址文本，避免前端流程被阻断
      return res.json({
        companyName: ai.companyName || inferCompanyName(input),
        addressHint: ai.addressHint || input,
        preciseAddress: ai.addressHint || input,
        district: ai.district || null,
        bizcircle: ai.bizcircle || null,
        confidence: "low",
        source: "raw_fallback",
        trace: [...trace, "所有自动链路失败，回退使用原始/AI文本地址"]
      });
    }

    const detailed = buildDetailedAddress([
      webResolved.result.district || ai.district,
      webResolved.result.township || ai.bizcircle,
      webResolved.result.preciseAddress || webAi?.addressHint || ai.addressHint
    ]);
    return res.json({
      companyName: ai.companyName,
      addressHint: detailed || webResolved.result.preciseAddress || webAi?.addressHint || ai.addressHint,
      preciseAddress: detailed || webResolved.result.preciseAddress || webAi?.addressHint || ai.addressHint,
      district: webResolved.result.district || ai.district || null,
      bizcircle: webResolved.result.township || ai.bizcircle || null,
      confidence: "medium",
      source: "web_search_fallback",
      trace
    });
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
    const result = await buildCompanyResolveCandidates(input, traceId);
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
  const rows = db
    .prepare("SELECT id, name, address, created_at FROM company_locations ORDER BY id DESC")
    .all();
  res.json(rows);
});

app.post("/api/company/locations", async (req, res) => {
  const name = normalizeText(req.body?.name);
  const address = normalizeText(req.body?.address);
  if (!name || !address) {
    return res.status(400).json({ error: "公司名称和地址不能为空" });
  }

  let finalAddress = address;
  try {
    const g = (await geocodeByAmap(address)) || (await searchPoiByAmap(address));
    if (g) {
      finalAddress =
        buildDetailedAddress([g.district, g.township, g.preciseAddress]) || g.preciseAddress || address;
    }
    if (!isDetailedAddress(finalAddress)) {
      try {
        const ai = await resolveCompanyByAi(`${name}，${address}`, getAiConfig());
        const g2 = (await geocodeByAmap(ai.addressHint)) || (await searchPoiByAmap(ai.addressHint));
        if (g2) {
          finalAddress =
            buildDetailedAddress([g2.district, g2.township, g2.preciseAddress]) ||
            g2.preciseAddress ||
            finalAddress;
        } else if (ai.addressHint) {
          finalAddress = buildDetailedAddress([ai.district, ai.bizcircle, ai.addressHint]) || finalAddress;
        }
      } catch {
        // AI 回退失败不阻塞保存
      }
    }
  } catch {
    // geocode 失败时回退到输入地址
  }

  const result = db.prepare("INSERT INTO company_locations (name, address) VALUES (?, ?)").run(name, finalAddress);
  res.json({ id: result.lastInsertRowid, name, address: finalAddress });
});

app.delete("/api/company/locations/:id", (req, res) => {
  const id = Number(req.params.id);
  if (!Number.isFinite(id)) {
    return res.status(400).json({ error: "无效 ID" });
  }
  db.prepare("DELETE FROM company_locations WHERE id = ?").run(id);
  res.json({ ok: true });
});

app.patch("/api/rental/candidates/:id/status", (req, res) => {
  const id = Number(req.params.id);
  const { status } = req.body;
  const allowed = ["待筛选", "已联系", "已看房", "备选", "已排除"];

  if (!allowed.includes(status)) {
    return res.status(400).json({ error: "无效状态" });
  }

  db.prepare(
    "UPDATE rental_candidates SET status = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?"
  ).run(status, id);

  res.json({ ok: true });
});

app.delete("/api/rental/candidates/:id", (req, res) => {
  const id = Number(req.params.id);
  db.prepare("DELETE FROM rental_candidates WHERE id = ?").run(id);
  res.json({ ok: true });
});

app.get("*", (req, res) => {
  res.sendFile(path.join(__dirname, "public", "index.html"));
});

app.listen(PORT, () => {
  console.log(`Rental Radar running at http://localhost:${PORT}`);
});
