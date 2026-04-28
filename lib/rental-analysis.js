import {
  clipText,
  inferLayoutFromText,
  inferSourceSiteFromUrl,
  normalizeLayoutValue,
  normalizeText,
  safeJsonParse
} from "./text.js";

const DEFAULT_TARGET_ADDRESS = "深圳市南山区文昌南街9号东部工业区A2栋202";
const AI_REQUEST_TIMEOUT_MS = 20000;

function buildDetailedPrompt({ url, sourceRawText, targetAddress }) {
  return `
你是一个深圳租房信息结构化分析助手。

用户会提供房源链接和/或房源描述。你的任务是：
1. 提取结构化字段；
2. 识别租房风险；
3. 识别优点；
4. 给出 0-100 分；
5. 给出筛选决策。

目标通勤地址：
${targetAddress || DEFAULT_TARGET_ADDRESS}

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
  "layout": "一室一卫" | "两室一卫" | "两室一厅一卫" | string | null,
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
- layout 字段优先输出标准值：一室一卫、两室一卫、两室一厅一卫。
`;
}

function buildStreamPrompt({ url, sourceRawText, targetAddress }) {
  return buildDetailedPrompt({ url, sourceRawText, targetAddress });
}

function parseNumberFromMatch(text) {
  const value = Number(String(text || "").replace(/[^\d.]/g, ""));
  return Number.isFinite(value) ? value : null;
}

function extractTitleFromText(text) {
  const lines = String(text || "")
    .split(/[\r\n]+/)
    .map((line) => normalizeText(line))
    .filter(Boolean);

  for (const line of lines) {
    if (
      /元\/月|平米|建筑面积|朝向|楼层|出租方式|户型/.test(line) ||
      /^(整租|合租)$/.test(line)
    ) {
      continue;
    }
    if (/室|厅|卫|公寓|花园|苑|园|城|府|台|湾|里|厦|阁|居/.test(line)) {
      return line;
    }
  }
  return lines[0] || null;
}

function extractFieldByLabel(text, labels) {
  const lines = String(text || "")
    .split(/[\r\n]+/)
    .map((line) => normalizeText(line));

  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i];
    if (!line) continue;
    for (const label of labels) {
      if (line === label) {
        const previousLine = lines[i - 1];
        if (previousLine) return previousLine;
        const nextLine = lines[i + 1];
        if (nextLine) return nextLine;
      }
      if (line.startsWith(`${label}：`) || line.startsWith(`${label}:`)) {
        return normalizeText(line.slice(label.length + 1));
      }
    }
  }
  return null;
}

function extractRentFromText(text) {
  const directMatch = String(text || "").match(/(\d{3,6})\s*元\s*\/\s*月/);
  if (directMatch) return Number(directMatch[1]);
  return parseNumberFromMatch(extractFieldByLabel(text, ["租金", "价格"]));
}

function extractAreaFromText(text) {
  const directMatch = String(text || "").match(/(\d+(?:\.\d+)?)\s*平米/);
  if (directMatch) return Number(directMatch[1]);
  return parseNumberFromMatch(extractFieldByLabel(text, ["建筑面积", "面积"]));
}

function extractOrientationFromText(text) {
  const value =
    extractFieldByLabel(text, ["朝向"]) ||
    String(text || "").match(/\b(东南|东北|西南|西北|南北|东西|东|南|西|北)\b/)?.[1];
  return value || null;
}

function extractFloorFromText(text) {
  const value =
    extractFieldByLabel(text, ["楼层", "楼层（共7层）"]) ||
    String(text || "").match(/(高楼层|中楼层|低楼层|[\u4e00-\u9fa5]+楼层|\d+\/\d+层)/)?.[1];
  return value || null;
}

function extractLayoutText(text) {
  const value =
    extractFieldByLabel(text, ["户型"]) ||
    String(text || "").match(/(\d室\d厅\d卫|\d室\d卫|一室一厅一卫|一室一厅|一室|两室一厅一卫|两室一卫|两室)/)?.[1];
  return normalizeLayoutValue(value);
}

function applyTextFallbacks(parsed, sourceRawText) {
  const fallbackTitle = extractTitleFromText(sourceRawText);
  const fallbackRent = extractRentFromText(sourceRawText);
  const fallbackArea = extractAreaFromText(sourceRawText);
  const fallbackOrientation = extractOrientationFromText(sourceRawText);
  const fallbackFloor = extractFloorFromText(sourceRawText);
  const fallbackLayout = extractLayoutText(sourceRawText);

  return {
    ...parsed,
    title:
      parsed.title && parsed.title !== "未命名房源"
        ? parsed.title
        : fallbackTitle || parsed.title || "未命名房源",
    rentMonthly: Number.isFinite(parsed.rentMonthly) ? parsed.rentMonthly : fallbackRent,
    areaSqm: Number.isFinite(parsed.areaSqm) ? parsed.areaSqm : fallbackArea,
    orientation: parsed.orientation || fallbackOrientation,
    floor: parsed.floor || fallbackFloor,
    layout: normalizeLayoutValue(parsed.layout) || fallbackLayout
  };
}

function createHttpError(status, error, detail, trace) {
  const err = new Error(error);
  err.status = status;
  err.detail = detail;
  err.trace = trace;
  return err;
}

function buildManualFallbackMessage(detail) {
  const base = "无法自动读取网页内容，请直接粘贴房源文案、聊天记录或页面正文后再分析";
  if (!detail) return base;
  return `${base}。抓取原因：${detail}`;
}

export async function analyzeRentalCandidate({
  payload,
  aiConfig,
  resolveListingText,
  persistCandidate,
  promptMode = "full",
  onTrace
}) {
  const { url, rawText, targetAddress, save } = payload || {};
  const trace = [];
  const pushTrace = (stage, message) => {
    const item = { stage, message };
    trace.push(item);
    onTrace?.(item, trace);
  };

  pushTrace("request_received", "收到分析请求");

  if (!url && !rawText) {
    throw createHttpError(400, "请至少提供房源链接或房源描述", null, trace);
  }

  if (!aiConfig?.apiKey) {
    throw createHttpError(
      500,
      "服务端缺少 MiniMax 配置：请在项目根目录 .env 中填写 MINIMAX_API_KEY",
      null,
      trace
    );
  }

  let sourceRawText = String(rawText || "").replace(/\r\n/g, "\n").trim();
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
        throw createHttpError(400, buildManualFallbackMessage(fetched.error), fetched.error, trace);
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

  const promptBuilder = promptMode === "stream" ? buildStreamPrompt : buildDetailedPrompt;
  const prompt = promptBuilder({ url, sourceRawText, targetAddress });

  try {
    pushTrace("llm_start", `调用模型 ${aiConfig.model}，输入文本 ${sourceRawText.length} 字符`);
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), AI_REQUEST_TIMEOUT_MS);
    let response;
    let data;
    try {
      response = await fetch(`${aiConfig.baseUrl}/chat/completions`, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${aiConfig.apiKey}`,
          "Content-Type": "application/json"
        },
        body: JSON.stringify({
          model: aiConfig.model,
          messages: [
            { role: "system", content: "你只输出合法 JSON。" },
            { role: "user", content: prompt }
          ],
          temperature: 0.1
        }),
        signal: controller.signal
      });
      data = await response.json();
    } catch (error) {
      if (error?.name === "AbortError") {
        pushTrace("llm_timeout", `模型响应超过 ${AI_REQUEST_TIMEOUT_MS / 1000} 秒，已中止`);
        throw createHttpError(
          504,
          `AI 分析超时（>${AI_REQUEST_TIMEOUT_MS / 1000} 秒）`,
          "模型返回过慢，请稍后重试，或改用手动粘贴精简版房源文案",
          trace
        );
      }
      throw error;
    } finally {
      clearTimeout(timeout);
    }

    if (!response.ok) {
      pushTrace("llm_failed", "模型调用失败");
      throw createHttpError(
        500,
        "AI 分析失败",
        data?.error?.message || data?.message || JSON.stringify(data),
        trace
      );
    }

    pushTrace("llm_success", "模型返回成功，开始解析结构化结果");
    const content = data?.choices?.[0]?.message?.content || data?.reply || "";
    const parsed = applyTextFallbacks(safeJsonParse(content), sourceRawText);
    pushTrace("parse_success", "结构化 JSON 解析成功");

    const candidate = {
      ...parsed,
      sourceUrl: url || parsed.sourceUrl || null,
      sourceSite: parsed.source || inferSourceSiteFromUrl(url || parsed.sourceUrl) || null,
      rawText: sourceRawText || "",
      layout:
        normalizeLayoutValue(parsed.layout) ||
        inferLayoutFromText(parsed.title, parsed.analysis, sourceRawText),
      extractionMeta,
      trace
    };

    if (save === false) {
      pushTrace("preview_ready", "分析完成，返回预览结果（未入库）");
      return { candidate, trace, saved: false };
    }

    const id = await persistCandidate(candidate);
    pushTrace("saved", `分析结果已入库，ID=${id}`);
    return { candidate: { id, ...candidate }, trace, saved: true };
  } catch (error) {
    if (error?.status) throw error;
    pushTrace("analyze_exception", `分析异常：${String(error)}`);
    throw createHttpError(500, "AI 分析失败", String(error), trace);
  }
}
