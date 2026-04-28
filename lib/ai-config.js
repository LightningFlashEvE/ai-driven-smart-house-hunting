import fs from "node:fs";

export function createAiConfigStore({ settingsPath, defaults }) {
  let runtimeConfig = {
    ...defaults,
    sourceHomeLinks: Array.isArray(defaults?.sourceHomeLinks) ? defaults.sourceHomeLinks : [],
    sourceQueryLinks: Array.isArray(defaults?.sourceQueryLinks) ? defaults.sourceQueryLinks : []
  };

  function normalizeSourceLinks(value) {
    if (Array.isArray(value)) {
      return value.map((item) => String(item || "").trim()).filter(Boolean);
    }
    return String(value || "")
      .split(/\r?\n/)
      .map((item) => item.trim())
      .filter(Boolean);
  }

  function load() {
    try {
      if (!fs.existsSync(settingsPath)) return;
      const parsed = JSON.parse(fs.readFileSync(settingsPath, "utf-8"));
      runtimeConfig = {
        apiKey: String(parsed?.apiKey || defaults.apiKey || "").trim(),
        model: String(parsed?.model || defaults.model || "abab6.5s-chat").trim(),
        baseUrl: String(parsed?.baseUrl || defaults.baseUrl || "https://api.minimaxi.com/v1").trim(),
        sourceHomeLinks: normalizeSourceLinks(parsed?.sourceHomeLinks || parsed?.sourceLinks),
        sourceQueryLinks: normalizeSourceLinks(parsed?.sourceQueryLinks)
      };
    } catch (error) {
      console.warn("加载 AI 设置失败，将使用默认配置：", String(error));
    }
  }

  function save(config) {
    runtimeConfig = {
      apiKey: String(config?.apiKey || "").trim(),
      model: String(config?.model || "abab6.5s-chat").trim(),
      baseUrl: String(config?.baseUrl || "https://api.minimaxi.com/v1").trim().replace(/\/+$/, ""),
      sourceHomeLinks: normalizeSourceLinks(config?.sourceHomeLinks),
      sourceQueryLinks: normalizeSourceLinks(config?.sourceQueryLinks)
    };
    fs.writeFileSync(settingsPath, JSON.stringify(runtimeConfig, null, 2), "utf-8");
  }

  function get() {
    return {
      apiKey: String(runtimeConfig.apiKey || "").trim(),
      model: String(runtimeConfig.model || "abab6.5s-chat").trim(),
      baseUrl: String(runtimeConfig.baseUrl || "https://api.minimaxi.com/v1")
        .trim()
        .replace(/\/+$/, ""),
      sourceHomeLinks: normalizeSourceLinks(runtimeConfig.sourceHomeLinks),
      sourceQueryLinks: normalizeSourceLinks(runtimeConfig.sourceQueryLinks)
    };
  }

  return {
    load,
    save,
    get
  };
}
