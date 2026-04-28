export function safeJsonParse(text) {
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
        // Continue trying shorter JSON snippets.
      }
    }

    throw new Error("AI 返回内容不是合法 JSON");
  }
}

export function normalizeText(text) {
  return String(text || "")
    .replace(/\s+/g, " ")
    .trim();
}

export function clipText(text, maxLen = 8000) {
  if (!text) return "";
  return text.length > maxLen ? `${text.slice(0, maxLen)}...` : text;
}

export function normalizeLayoutValue(value) {
  const text = String(value || "").replace(/\s+/g, "");
  if (!text) return null;
  if (
    /(^|[^三])1室|一室|单间|开间|studio|独卫/.test(text) &&
    !/2室|两室|二室/.test(text)
  ) {
    return "一室一卫";
  }
  if (/2室1厅1卫|两室一厅一卫|二室一厅一卫/.test(text)) return "两室一厅一卫";
  if (/2室1卫|两室一卫|二室一卫/.test(text)) return "两室一卫";
  if (/2室|两室|二室/.test(text)) return "两室一卫";
  return value || null;
}

export function inferLayoutFromText(...parts) {
  const merged = parts.map((part) => String(part || "")).join(" ").replace(/\s+/g, "");
  return normalizeLayoutValue(merged);
}

export function inferSourceSiteFromUrl(url) {
  if (!url) return null;
  let host = "";
  try {
    host = new URL(String(url)).host.toLowerCase();
  } catch {
    return null;
  }
  if (!host) return null;
  if (host.includes("ziroom.com")) return "自如";
  if (host.includes("58.com")) return "58同城";
  if (host.includes("anjuke.com")) return "安居客";
  if (host.includes("fang.com")) return "房天下";
  if (host.includes("ke.com") || host.includes("lianjia.com")) return "贝壳";
  return null;
}

export function isLikelyBlockedContent(text) {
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
