import {
  clipText,
  inferLayoutFromText,
  normalizeLayoutValue,
  normalizeText,
  safeJsonParse
} from "./text.js";

const DEFAULT_TARGET_ADDRESS = "深圳市南山区文昌南街9号东部工业区A2栋202";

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
}

function buildStreamPrompt({ url, sourceRawText, targetAddress }) {
  return `
你是一个深圳租房信息结构化分析助手。
用户会提供房源链接和/或房源描述。你的任务是提取结构化字段并给出筛选建议。
目标通勤地址：${targetAddress || DEFAULT_TARGET_ADDRESS}
房源链接：${url || "无"}
房源原文：${sourceRawText || "无"}
请只返回合法 JSON，不要 Markdown，不要解释，不要代码块。
`;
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
    const response = await fetch(`${aiConfig.baseUrl}/chat/completions`, {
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
      })
    });

    const data = await response.json();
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
