import { load as loadHtml } from "cheerio";
import { normalizeText, safeJsonParse } from "./text.js";

export function createCompanyResolver({
  amapWebKey,
  aiConfigStore,
  appendResolveLog,
  getResolveCache,
  setResolveCache,
  fetchJsonWithTimeout,
  resolveHttpTimeoutMs
}) {
  function inferCompanyName(input) {
    const text = normalizeText(input);
    if (!text) return "未命名公司";
    const first = text
      .split(/[，,。；;、\n]/)
      .map((item) => item.trim())
      .find(Boolean);
    return first || text.slice(0, 24);
  }

  function buildDetailedAddress(parts = []) {
    const normalized = parts
      .map((value) => normalizeText(value))
      .filter(Boolean)
      .map((value) => value.replace(/^深圳市?/, ""));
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

  async function geocodeByAmap(address) {
    const query = normalizeText(address);
    if (!query || !amapWebKey) return null;
    const url = `https://restapi.amap.com/v3/geocode/geo?key=${encodeURIComponent(
      amapWebKey
    )}&city=深圳&address=${encodeURIComponent(query)}`;
    let data;
    try {
      ({ data } = await fetchJsonWithTimeout(url, {}, resolveHttpTimeoutMs));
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
    if (!query || !amapWebKey) return null;
    const url = `https://restapi.amap.com/v3/place/text?key=${encodeURIComponent(
      amapWebKey
    )}&city=深圳&citylimit=true&keywords=${encodeURIComponent(
      query
    )}&offset=5&page=1&extensions=base`;
    let data;
    try {
      ({ data } = await fetchJsonWithTimeout(url, {}, resolveHttpTimeoutMs));
    } catch {
      return null;
    }
    if (String(data?.status) !== "1" || Number(data?.count || 0) < 1) return null;
    const pois = Array.isArray(data?.pois) ? data.pois : [];
    const poi =
      pois.find(
        (item) =>
          normalizeText(item?.name).includes(query) || query.includes(normalizeText(item?.name))
      ) || pois[0];
    if (!poi) return null;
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
  }

  async function searchPoiCandidatesByAmap(keyword, limit = 5) {
    const query = normalizeText(keyword);
    if (!query || !amapWebKey) return [];
    const url = `https://restapi.amap.com/v3/place/text?key=${encodeURIComponent(
      amapWebKey
    )}&city=深圳&citylimit=true&keywords=${encodeURIComponent(query)}&offset=${Math.max(
      1,
      Math.min(10, Number(limit) || 5)
    )}&page=1&extensions=base`;
    let data;
    try {
      ({ data } = await fetchJsonWithTimeout(url, {}, resolveHttpTimeoutMs));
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

  async function resolveCompanyByAi(input, aiConfig = aiConfigStore.get()) {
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
        ? parsed.addressCandidates.map((value) => normalizeText(value)).filter(Boolean).slice(0, 6)
        : [],
      district: parsed.district || null,
      bizcircle: parsed.bizcircle || null,
      confidence: parsed.confidence || "low"
    };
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
      $(".result").each((_, element) => {
        if (items.length >= 6) return false;
        const title = normalizeText($(element).find(".result__a").text());
        const snippet = normalizeText($(element).find(".result__snippet").text());
        const href = normalizeText($(element).find(".result__a").attr("href"));
        if (title || snippet) items.push({ title, snippet, href });
        return undefined;
      });
      return items;
    } catch {
      return [];
    }
  }

  async function refineAddressFromWebHints(input, hints, aiConfig = aiConfigStore.get()) {
    const { apiKey, model, baseUrl } = aiConfig;
    if (!apiKey || !Array.isArray(hints) || !hints.length) return null;
    const prompt = `
你是深圳地址纠错助手。根据用户输入和网页检索片段，提炼一个最可能可被地图定位的详细地址。

用户输入：
${input}

检索片段：
${hints
  .map(
    (hint, index) =>
      `${index + 1}. 标题：${hint.title || "-"}；摘要：${hint.snippet || "-"}；链接：${
        hint.href || "-"
      }`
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
        ? parsed.addressCandidates.map((value) => normalizeText(value)).filter(Boolean).slice(0, 6)
        : [],
      confidence: parsed.confidence || "low"
    };
  }

  async function resolveCompany(input) {
    const normalizedInput = normalizeText(input);
    const trace = [];
    trace.push("尝试高德直接解析输入");
    const directResolved = await resolveByAmapCandidates([normalizedInput]);
    if (directResolved) {
      const detailed = buildDetailedAddress([
        directResolved.result.district,
        directResolved.result.township,
        directResolved.result.preciseAddress
      ]);
      return {
        companyName: inferCompanyName(normalizedInput),
        addressHint: detailed || directResolved.result.preciseAddress,
        preciseAddress: detailed || directResolved.result.preciseAddress,
        district: directResolved.result.district,
        bizcircle: directResolved.result.township,
        confidence: "high",
        source: "amap_direct",
        trace
      };
    }

    trace.push("高德直解失败，尝试 AI 结构化地址");
    const ai = await resolveCompanyByAi(normalizedInput, aiConfigStore.get());
    const aiCandidates = [
      ai.addressHint,
      ...(ai.addressCandidates || []),
      `${ai.district || ""}${ai.bizcircle || ""}${ai.addressHint}`
    ]
      .map((value) => normalizeText(value))
      .filter(Boolean);
    const aiResolved = await resolveByAmapCandidates(aiCandidates);
    if (aiResolved) {
      const detailed = buildDetailedAddress([
        aiResolved.result.district || ai.district,
        aiResolved.result.township || ai.bizcircle,
        aiResolved.result.preciseAddress || ai.addressHint
      ]);
      return {
        companyName: ai.companyName,
        addressHint: detailed || aiResolved.result.preciseAddress || ai.addressHint,
        preciseAddress: detailed || aiResolved.result.preciseAddress || ai.addressHint,
        district: aiResolved.result.district || ai.district || null,
        bizcircle: aiResolved.result.township || ai.bizcircle || null,
        confidence: "high",
        source: "ai_fallback",
        trace
      };
    }

    trace.push("AI结构化 + 高德仍失败，尝试网页检索补充");
    const webHints = await fetchWebAddressHints(`${ai.companyName || inferCompanyName(normalizedInput)} 深圳 地址`);
    const webAi = await refineAddressFromWebHints(normalizedInput, webHints, aiConfigStore.get());
    const webCandidates = [webAi?.addressHint, ...(webAi?.addressCandidates || [])]
      .map((value) => normalizeText(value))
      .filter(Boolean);
    const webResolved = await resolveByAmapCandidates(webCandidates);
    if (!webResolved) {
      return {
        companyName: ai.companyName || inferCompanyName(normalizedInput),
        addressHint: ai.addressHint || normalizedInput,
        preciseAddress: ai.addressHint || normalizedInput,
        district: ai.district || null,
        bizcircle: ai.bizcircle || null,
        confidence: "low",
        source: "raw_fallback",
        trace: [...trace, "所有自动链路失败，回退使用原始/AI文本地址"]
      };
    }

    const detailed = buildDetailedAddress([
      webResolved.result.district || ai.district,
      webResolved.result.township || ai.bizcircle,
      webResolved.result.preciseAddress || webAi?.addressHint || ai.addressHint
    ]);
    return {
      companyName: ai.companyName,
      addressHint: detailed || webResolved.result.preciseAddress || webAi?.addressHint || ai.addressHint,
      preciseAddress:
        detailed || webResolved.result.preciseAddress || webAi?.addressHint || ai.addressHint,
      district: webResolved.result.district || ai.district || null,
      bizcircle: webResolved.result.township || ai.bizcircle || null,
      confidence: "medium",
      source: "web_search_fallback",
      trace
    };
  }

  async function buildCompanyResolveCandidates(input, traceId = "") {
    const normalizedInput = normalizeText(input);
    const logStage = (stage, payload = {}) => {
      if (!traceId) return;
      appendResolveLog(traceId, stage, payload);
    };
    const companyName = inferCompanyName(normalizedInput);
    const cacheKey = normalizedInput.toLowerCase();
    const cached = getResolveCache(cacheKey);
    if (cached) {
      logStage("cache_hit", { cacheKey });
      return cached;
    }
    const list = [];
    const seen = new Set();
    const pushCandidate = (raw, source = "amap", confidence = "medium") => {
      const detailed =
        buildDetailedAddress([raw?.district, raw?.township, raw?.preciseAddress]) || raw?.preciseAddress;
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

    logStage("amap_geocode_input_start", { input: normalizedInput });
    const [directGeo, directPois] = await Promise.all([
      geocodeByAmap(normalizedInput),
      searchPoiCandidatesByAmap(normalizedInput, 5)
    ]);
    if (directGeo) pushCandidate(directGeo, "amap_geocode", "high");
    logStage("amap_geocode_input_done", { hit: Boolean(directGeo) });
    logStage("amap_poi_input_start", { input: normalizedInput });
    directPois.forEach((poi) => pushCandidate(poi, "amap_poi", "high"));
    logStage("amap_poi_input_done", { count: directPois.length });

    if (!list.length) {
      logStage("ai_struct_start", {});
      let ai = null;
      try {
        ai = await resolveCompanyByAi(normalizedInput, aiConfigStore.get());
      } catch (error) {
        logStage("ai_struct_failed", { error: String(error?.message || error) });
      }

      if (ai) {
        logStage("ai_struct_done", {
          companyName: ai.companyName,
          addressHint: ai.addressHint,
          candidateCount: (ai.addressCandidates || []).length
        });
        const aiQueries = [
          ai.addressHint,
          ...(ai.addressCandidates || []),
          `${ai.district || ""}${ai.bizcircle || ""}${ai.addressHint}`
        ]
          .map((value) => normalizeText(value))
          .filter(Boolean);
        const aiResults = await Promise.all(
          aiQueries.slice(0, 4).map(async (query) => {
            const [g, pois] = await Promise.all([
              geocodeByAmap(query),
              searchPoiCandidatesByAmap(query, 3)
            ]);
            return { query, g, pois };
          })
        );
        aiResults.forEach(({ query, g, pois }) => {
          logStage("ai_query_result", { query, geocodeHit: Boolean(g), poiCount: pois.length });
          if (g) pushCandidate(g, "ai_geocode", "high");
          pois.forEach((poi) => pushCandidate(poi, "ai_poi", "high"));
        });
      }

      if (!list.length && !ai) {
        logStage("fast_fallback_no_ai", { reason: "ai_failed_or_timeout" });
        list.push({
          address: normalizedInput,
          district: null,
          bizcircle: null,
          source: "raw_fallback",
          confidence: "low"
        });
      }

      if (!list.length) {
        logStage("web_fallback_start", {});
        const webHints = await fetchWebAddressHints(`${ai?.companyName || companyName} 深圳 地址`);
        logStage("web_fallback_hints", { count: webHints.length });
        let webAi = null;
        try {
          webAi = await refineAddressFromWebHints(normalizedInput, webHints, aiConfigStore.get());
        } catch (error) {
          logStage("web_refine_failed", { error: String(error?.message || error) });
        }
        const webQueries = [webAi?.addressHint, ...(webAi?.addressCandidates || [])]
          .map((value) => normalizeText(value))
          .filter(Boolean);
        const webResults = await Promise.all(
          webQueries.slice(0, 3).map(async (query) => {
            const [g, pois] = await Promise.all([
              geocodeByAmap(query),
              searchPoiCandidatesByAmap(query, 2)
            ]);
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
      logStage("raw_fallback", { input: normalizedInput });
      list.push({
        address: normalizedInput,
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

  async function refineCompanyLocation(name, address) {
    const normalizedName = normalizeText(name);
    const normalizedAddress = normalizeText(address);
    let finalAddress = normalizedAddress;

    try {
      const geocoded = (await geocodeByAmap(normalizedAddress)) || (await searchPoiByAmap(normalizedAddress));
      if (geocoded) {
        finalAddress =
          buildDetailedAddress([geocoded.district, geocoded.township, geocoded.preciseAddress]) ||
          geocoded.preciseAddress ||
          normalizedAddress;
      }
      if (!isDetailedAddress(finalAddress)) {
        try {
          const ai = await resolveCompanyByAi(`${normalizedName}，${normalizedAddress}`, aiConfigStore.get());
          const geocodedAi = (await geocodeByAmap(ai.addressHint)) || (await searchPoiByAmap(ai.addressHint));
          if (geocodedAi) {
            finalAddress =
              buildDetailedAddress([
                geocodedAi.district,
                geocodedAi.township,
                geocodedAi.preciseAddress
              ]) ||
              geocodedAi.preciseAddress ||
              finalAddress;
          } else if (ai.addressHint) {
            finalAddress =
              buildDetailedAddress([ai.district, ai.bizcircle, ai.addressHint]) || finalAddress;
          }
        } catch {
          // Ignore AI fallback failures during save.
        }
      }
    } catch {
      // Keep the input address when remote resolution fails.
    }

    return finalAddress;
  }

  return {
    buildCompanyResolveCandidates,
    geocodeByAmap,
    inferCompanyName,
    refineCompanyLocation,
    resolveByAmapCandidates,
    resolveCompany,
    resolveCompanyByAi,
    searchPoiByAmap
  };
}
