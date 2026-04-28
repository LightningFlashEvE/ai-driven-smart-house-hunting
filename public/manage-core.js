const STATUS_OPTIONS = ["待筛选", "已联系", "已看房", "备选", "已排除"];
const SOURCE_SITE_OPTIONS = ["", "自如", "58同城", "安居客", "房天下", "贝壳"];
const DEFAULT_PAGE_SIZE = 10;

function esc(text) {
  return String(text || "").replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");
}

function formatDateTime(input) {
  if (!input) return "-";
  const date = new Date(input);
  if (Number.isNaN(date.getTime())) return "-";
  return date.toLocaleString("zh-CN", { hour12: false });
}

function toFriendlyFetchError(error) {
  const message = String(error?.message || error || "");
  if (message.includes("Failed to fetch") || message.includes("NetworkError")) {
    return "无法连接后端服务（http://localhost:3000），请确认服务已启动并刷新页面重试";
  }
  return message || "请求失败";
}

async function fetchJsonSafe(url, options = {}) {
  let response;
  try {
    response = await fetch(url, options);
  } catch (error) {
    throw new Error(toFriendlyFetchError(error));
  }

  const text = await response.text();
  let data = {};
  try {
    data = text ? JSON.parse(text) : {};
  } catch {
    data = { error: text || "服务返回了非 JSON 内容" };
  }

  if (!response.ok) {
    throw new Error(data?.error || data?.detail || `请求失败（HTTP ${response.status}）`);
  }
  return data;
}

async function updateSourceSite(id, sourceSite) {
  await fetchJsonSafe(`/api/rental/candidates/${id}/source-site`, {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ sourceSite })
  });
}

async function streamAnalyze(payload, onEvent) {
  const response = await fetch("/api/rental/analyze-stream", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload)
  });
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  while (true) {
    const { value, done } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
    const lines = buffer.split("\n");
    buffer = lines.pop() || "";
    for (const line of lines) {
      if (!line.trim()) continue;
      onEvent(JSON.parse(line));
    }
  }
  if (buffer.trim()) onEvent(JSON.parse(buffer));
}

function createNoticeHandler(element) {
  return (text, isError = false) => {
    if (!element) return;
    element.textContent = text;
    element.style.color = isError ? "#f87171" : "#94a3b8";
  };
}

function toManualPasteGuidance(detail = "") {
  const suffix = detail ? `。原因：${detail}` : "";
  return `自动抓取失败，请直接粘贴房源文案、聊天记录或页面正文后再分析${suffix}`;
}

function isLowConfidenceAnalysis(item) {
  const titleEmpty = !item?.title || item.title === "未命名房源";
  const missingCore =
    !Number.isFinite(item?.rentMonthly) &&
    !item?.layout &&
    !Number.isFinite(item?.areaSqm) &&
    !item?.district &&
    !item?.bizcircle;
  const likelyBlocked =
    String(item?.analysis || "").includes("访问受限") ||
    String(item?.analysis || "").includes("无法获取房源实际信息") ||
    String(item?.extractionMeta?.note || "").includes("抓取");
  return titleEmpty && missingCore && likelyBlocked;
}

  function renderAnalyzePreview(previewEl, item) {
  if (!previewEl) return;
  if (!item) {
    previewEl.style.display = "none";
    previewEl.innerHTML = "";
    return;
  }

  function renderSourceLinkPreview(previewEl, data) {
    if (!previewEl) return;
    if (!data) {
      previewEl.style.display = "none";
      previewEl.innerHTML = "";
      return;
    }
    const verdict = data.fetchFriendly ? "可用于查找房子" : "不适合稳定查房";
    previewEl.style.display = "block";
    previewEl.innerHTML = `
      <div><strong>网站查房测试结果</strong></div>
      <div>站点：${esc(data.host || "-")}</div>
      <div>结论：${esc(verdict)}</div>
      <div>查房评分：${data.friendlinessScore || 0} / 100</div>
      <div>发现详情页候选：${data.discoveredListingCount || 0}</div>
      <div>当前链接像详情页：${data.isDirectListing ? "是" : "否"}</div>
      <div>页面标题：${esc(data.title || "-")}</div>
      <div>页面摘要：${esc(data.metaDescription || "-")}</div>
      <div>正文提取长度：${data.extractedLength || 0}</div>
      <div>说明：${esc(data.detail || "无")}</div>
      <div style="margin-top:8px;"><strong>提取样本</strong></div>
      <div>${esc(data.sample || "无")}</div>
    `;
  }
  const rentText = item.rentMonthly ? `¥${item.rentMonthly}/月` : "未知";
  const areaText = item.areaSqm ?? "未知";
  const extractionModeMap = {
    manual: "手动文本",
    http: "网页抓取(HTTP)",
    failed: "抓取失败后回退"
  };
  const extractionMode = extractionModeMap[item?.extractionMeta?.mode] || "未知";
  const extractionNote = item?.extractionMeta?.note || "无";
  const traceLines = (item?.trace || []).map((trace) => `- ${esc(trace.message)}`).join("<br>");
  previewEl.style.display = "block";
  previewEl.innerHTML = `
    <div><strong>AI分析结果预览（未保存）</strong></div>
    <div>过程：${esc(extractionMode)} ｜ 说明：${esc(extractionNote)}</div>
    <div>来源：${esc(item.sourceType === "ai" ? "AI" : "手动")}</div>
    <div>站点：${esc(item.sourceSite || "-")}</div>
    <div>标题：${esc(item.title || "未命名房源")}</div>
    <div>租金：${rentText} ｜ 户型：${esc(item.layout || "未知")} ｜ 面积：${areaText}㎡</div>
    <div>区域：${esc(item.district || "-")} ${esc(item.bizcircle || "")}</div>
    <div>决策：${esc(item.decision || "谨慎")} ｜ 评分：${item.score ?? 0}</div>
    <div>分析：${esc(item.analysis || "")}</div>
    <div style="margin-top:8px;"><strong>执行过程日志</strong></div>
    <div>${traceLines || "暂无过程日志"}</div>
  `;
}

export function initRentalManager(options = {}) {
  const noticeEl = document.getElementById(options.noticeId || "notice");
  const listingsEl = document.getElementById(options.listingsId || "listings");
  const analyzeBtn = document.getElementById(options.analyzeBtnId || "analyzeBtn");
  const saveBtn = document.getElementById(options.saveBtnId || "saveBtn");
  const testFetchBtn = document.getElementById(options.testFetchBtnId || "testFetchBtn");
  const testFetchListBtn = document.getElementById(options.testFetchListBtnId || "testFetchListBtn");
  const refreshBtn = document.getElementById(options.refreshBtnId || "refreshBtn");
  const analyzePreviewEl = document.getElementById(options.analyzePreviewId || "analyzePreview");
  const manualUrlEl = document.getElementById(options.manualUrlId || "manualUrl");
  const manualTextEl = document.getElementById(options.manualTextId || "manualText");
  const sourceHomeLinksInputEl = document.getElementById(options.sourceHomeLinksInputId || "sourceHomeLinksInput");
  const saveSourceHomeLinksBtnEl = document.getElementById(options.saveSourceHomeLinksBtnId || "saveSourceHomeLinksBtn");
  const discoverSourceQueryLinksBtnEl = document.getElementById(options.discoverSourceQueryLinksBtnId || "discoverSourceQueryLinksBtn");
  const autoAnalyzeSourcesBtnEl = document.getElementById(options.autoAnalyzeSourcesBtnId || "autoAnalyzeSourcesBtn");
  const sourceHomeLinksListEl = document.getElementById(options.sourceHomeLinksListId || "sourceHomeLinksList");
  const sourceQueryLinksListEl = document.getElementById(options.sourceQueryLinksListId || "sourceQueryLinksList");
  const sourceLinksNoticeEl = document.getElementById(options.sourceLinksNoticeId || "sourceLinksNotice");
  const sourceLinksPreviewEl = document.getElementById(options.sourceLinksPreviewId || "sourceLinksPreview");
  if (!noticeEl || !listingsEl || !analyzeBtn || !saveBtn || !refreshBtn || !manualUrlEl || !manualTextEl || !testFetchBtn || !testFetchListBtn || !sourceHomeLinksInputEl || !saveSourceHomeLinksBtnEl || !discoverSourceQueryLinksBtnEl || !autoAnalyzeSourcesBtnEl || !sourceHomeLinksListEl || !sourceQueryLinksListEl || !sourceLinksNoticeEl || !sourceLinksPreviewEl) {
    return null;
  }

  const setNotice = createNoticeHandler(noticeEl);
  const setSourceLinksNotice = createNoticeHandler(sourceLinksNoticeEl);
  const onListingsUpdated = options.onListingsUpdated || (() => {});
  const renderMode = options.renderMode || (listingsEl.tagName === "TBODY" ? "table" : "cards");
  const pageSize = options.pageSize || DEFAULT_PAGE_SIZE;
  const filterKeywordEl = document.getElementById("filterKeyword");
  const filterStatusEl = document.getElementById("filterStatus");
  const filterDecisionEl = document.getElementById("filterDecision");
  const filterLayoutEl = document.getElementById("filterLayout");
  const filterPriceRangeEl = document.getElementById("filterPriceRange");
  const sortByEl = document.getElementById("sortBy");
  const prevPageBtnEl = document.getElementById("prevPageBtn");
  const nextPageBtnEl = document.getElementById("nextPageBtn");
  const pageInfoEl = document.getElementById("pageInfo");

  let pendingAnalyzedCandidate = null;
  let analyzeProgressTimer = null;
  let allRows = [];
  let currentPage = 1;
  let sourceHomeLinks = [];
  let sourceQueryLinks = [];

  function normalizeUrlLines(value) {
    return String(value || "")
      .split(/\r?\n/)
      .map((item) => item.trim())
      .filter(Boolean);
  }

  async function discoverQuerySeedLinks() {
    discoverSourceQueryLinksBtnEl.disabled = true;
    setSourceLinksNotice("正在根据官网首页自动发现查询种子页...");
    try {
      const data = await fetchJsonSafe("/api/settings/source-links/discover-query", {
        method: "POST",
        headers: { "Content-Type": "application/json" }
      });
      sourceQueryLinks = Array.isArray(data?.sourceQueryLinks) ? data.sourceQueryLinks : [];
      renderSourceLinks();
      setSourceLinksNotice(`已自动发现 ${sourceQueryLinks.length} 条查询种子页`);
    } catch (error) {
      setSourceLinksNotice(String(error.message || error), true);
    } finally {
      discoverSourceQueryLinksBtnEl.disabled = false;
    }
  }

  function startAnalyzeProgress(urlProvided) {
    if (analyzeProgressTimer) clearInterval(analyzeProgressTimer);
    const startedAt = Date.now();
    setNotice(urlProvided ? "步骤1/3：准备分析请求..." : "步骤1/2：准备分析请求...");
    analyzeProgressTimer = setInterval(() => {
      const elapsed = Math.floor((Date.now() - startedAt) / 1000);
      if (urlProvided) {
        if (elapsed < 3) setNotice(`步骤2/3：尝试抓取网页内容中...（${elapsed}s）`);
        else if (elapsed < 9) setNotice(`步骤2/3：网页抓取处理中...（${elapsed}s）`);
        else setNotice(`步骤3/3：AI 推理中，请稍候...（${elapsed}s）`);
      } else {
        setNotice(`步骤2/2：AI 推理中...（${elapsed}s）`);
      }
    }, 1000);
  }

  function stopAnalyzeProgress() {
    if (analyzeProgressTimer) clearInterval(analyzeProgressTimer);
    analyzeProgressTimer = null;
  }

  function getFilteredRows(rows) {
    if (!filterKeywordEl || !filterStatusEl || !filterDecisionEl || !filterLayoutEl || !filterPriceRangeEl || !sortByEl) {
      return rows;
    }

    const keyword = filterKeywordEl.value.trim().toLowerCase();
    const status = filterStatusEl.value;
    const decision = filterDecisionEl.value;
    const layout = filterLayoutEl.value;
    const priceRange = filterPriceRangeEl.value;
    const filtered = rows.filter((item) => {
      if (status && item.status !== status) return false;
      if (decision && item.decision !== decision) return false;
      if (layout && item.layout !== layout) return false;
      if (priceRange) {
        const [min, max] = priceRange.split("-").map(Number);
        const rent = Number(item.rentMonthly || 0);
        if (!(rent >= min && rent <= max)) return false;
      }
      if (keyword) {
        const haystack = [item.title, item.district, item.bizcircle, item.metroStation, item.analysis]
          .filter(Boolean)
          .join(" ")
          .toLowerCase();
        if (!haystack.includes(keyword)) return false;
      }
      return true;
    });

    const [field, direction] = sortByEl.value.split("_");
    filtered.sort((a, b) => {
      const av = a[field] ?? 0;
      const bv = b[field] ?? 0;
      if (field.includes("At")) {
        const at = new Date(av || 0).getTime();
        const bt = new Date(bv || 0).getTime();
        return direction === "asc" ? at - bt : bt - at;
      }
      if (typeof av === "number" || typeof bv === "number") {
        return direction === "asc" ? Number(av || 0) - Number(bv || 0) : Number(bv || 0) - Number(av || 0);
      }
      return direction === "asc"
        ? String(av).localeCompare(String(bv))
        : String(bv).localeCompare(String(av));
    });

    return filtered;
  }

  async function loadUserListings() {
    const data = await fetchJsonSafe("/api/rental/candidates");
    allRows = Array.isArray(data) ? data : [];
    renderUserListings(allRows);
  }

  async function loadSourceLinks() {
    const data = await fetchJsonSafe("/api/settings/source-links");
    sourceHomeLinks = Array.isArray(data?.sourceHomeLinks) ? data.sourceHomeLinks : [];
    sourceQueryLinks = Array.isArray(data?.sourceQueryLinks) ? data.sourceQueryLinks : [];
    renderSourceLinks();
  }

  function renderSourceLinks() {
    const renderItems = (listEl, urls, type) => {
      if (!urls.length) {
        listEl.innerHTML = `<div class="listing">暂无链接，先添加一条试试。</div>`;
        return;
      }
      listEl.innerHTML = urls
        .map((url, index) => {
        let host = url;
        try {
          host = new URL(url).host;
        } catch {}
        return `
          <article class="listing">
            <div class="listing-top">
              <h3 class="listing-title">${esc(host)}</h3>
              <span class="pill">#${index + 1}</span>
            </div>
            <div class="meta"><div>${esc(url)}</div></div>
            <div class="row-actions">
              ${type === "query" ? `<button class="source-link-apply-btn" data-url="${esc(url)}" type="button">AI智能应用</button>` : ""}
              <button class="ghost source-link-test-btn" data-type="${type}" data-url="${esc(url)}" type="button">${type === "query" ? "测试查房能力" : "测试站点可用性"}</button>
              <button class="ghost source-link-delete-btn" data-type="${type}" data-url="${esc(url)}" type="button">删除</button>
            </div>
          </article>
        `;
      })
      .join("");
    };

    renderItems(sourceHomeLinksListEl, sourceHomeLinks, "home");
    renderItems(sourceQueryLinksListEl, sourceQueryLinks, "query");

    document.querySelectorAll(".source-link-apply-btn").forEach((element) => {
      element.addEventListener("click", async () => {
        const url = element.getAttribute("data-url");
        element.disabled = true;
        setSourceLinksNotice("正在根据该官网链接推荐附近房子并加入房子列表...");
        try {
          const data = await fetchJsonSafe("/api/rental/auto-analyze-source-link", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ url })
          });
          setSourceLinksNotice(
            `AI智能应用完成：发现 ${data.crawledCount || 0} 条详情链接，分析 ${data.analyzedCount || 0} 条，加入房子列表 ${data.savedCount || 0} 条`
          );
          await loadUserListings();
          onListingsUpdated();
        } catch (error) {
          setSourceLinksNotice(String(error.message || error), true);
        } finally {
          element.disabled = false;
        }
      });
    });
    document.querySelectorAll(".source-link-test-btn").forEach((element) => {
      element.addEventListener("click", () =>
        testFetchFriendliness(
          element.getAttribute("data-url"),
          element.getAttribute("data-type") === "home" ? "home" : "source"
        )
      );
    });
    document.querySelectorAll(".source-link-delete-btn").forEach((element) => {
      element.addEventListener("click", async () => {
        const url = element.getAttribute("data-url");
        const type = element.getAttribute("data-type");
        try {
          await fetchJsonSafe("/api/settings/source-links/delete", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ url, type })
          });
          setSourceLinksNotice("官网链接已删除");
          await loadSourceLinks();
        } catch (error) {
          setSourceLinksNotice(String(error.message || error), true);
        }
      });
    });
  }

  async function updateStatus(id, status) {
    await fetchJsonSafe(`/api/rental/candidates/${id}/status`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ status })
    });
  }

  async function deleteListing(id) {
    await fetchJsonSafe(`/api/rental/candidates/${id}`, { method: "DELETE" });
  }

  async function saveSourceLinks(type) {
    const inputEl = sourceHomeLinksInputEl;
    const saveBtnEl = saveSourceHomeLinksBtnEl;
    const currentLinks = sourceHomeLinks;
    const newLinks = normalizeUrlLines(inputEl.value);
    if (!newLinks.length) return setSourceLinksNotice("请先输入至少一个官网链接", true);
    saveBtnEl.disabled = true;
    setSourceLinksNotice("正在保存官网链接...");
    try {
      const merged = Array.from(new Set([...currentLinks, ...newLinks]));
      await fetchJsonSafe("/api/settings/source-links", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ type, sourceLinks: merged })
      });
      inputEl.value = "";
      setSourceLinksNotice(`已保存 ${newLinks.length} 条链接`);
      await loadSourceLinks();
      await discoverQuerySeedLinks();
    } catch (error) {
      setSourceLinksNotice(String(error.message || error), true);
    } finally {
      saveBtnEl.disabled = false;
    }
  }

  async function testFetchFriendliness(inputUrl, context = "manual") {
    const sourceInputUrl =
      inputUrl ||
      (context === "source" || context === "home"
        ? normalizeUrlLines(context === "home" ? sourceHomeLinksInputEl.value : "")[0] ||
          (context === "home" ? sourceHomeLinks[0] : sourceQueryLinks[0]) ||
          ""
        : manualUrlEl.value);
    const url = String(sourceInputUrl || "").trim();
    if (!url) {
      if (context === "source") {
        return setSourceLinksNotice("请先填写或选择查询种子页链接，再测试能否查找房子", true);
      }
      if (context === "home") {
        return setSourceLinksNotice("请先填写或选择官网首页链接，再测试站点可用性", true);
      }
      return setNotice("请先填写房子网页链接，再测试抓取情况", true);
    }
    testFetchBtn.disabled = true;
    testFetchListBtn.disabled = true;
    if (context === "source") {
      setSourceLinksNotice("正在测试这个查询页能否查找房子...");
      renderSourceLinkPreview(sourceLinksPreviewEl, null);
    } else if (context === "home") {
      setSourceLinksNotice("正在测试官网首页是否可访问并适合作为入口...");
      renderSourceLinkPreview(sourceLinksPreviewEl, null);
    } else {
      setNotice("正在测试当前房子网页链接抓取情况...");
    }
    try {
      const data = await fetchJsonSafe("/api/rental/test-source-fetch", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ url })
      });
      const verdict =
        context === "home"
          ? data.fetchFriendly
            ? "官网可用"
            : "官网不适合作为入口"
          : data.fetchFriendly
            ? "可查找房子"
            : "不适合查房";
      const summary =
        `测试结果：${verdict} ｜ 发现详情页 ${data.discoveredListingCount || 0} ｜ 查房评分 ${data.friendlinessScore || 0}` +
        `${data.isDirectListing ? " ｜ 当前链接像详情页" : ""}`;
      if (context === "source" || context === "home") {
        setSourceLinksNotice(summary, !data.fetchFriendly);
        renderSourceLinkPreview(sourceLinksPreviewEl, {
          ...data,
          fetchFriendly: data.fetchFriendly,
          friendlinessScore: data.friendlinessScore,
          detail:
            context === "home"
              ? `官网首页测试：${data.detail}`
              : `查询种子页测试：${data.detail}`
        });
      } else if (analyzePreviewEl) {
        setNotice(summary, !data.fetchFriendly);
        analyzePreviewEl.style.display = "block";
        analyzePreviewEl.innerHTML = `
          <div><strong>当前房子网页抓取测试</strong></div>
          <div>站点：${esc(data.host || "-")}</div>
          <div>结论：${esc(verdict)}</div>
          <div>抓取评分：${data.friendlinessScore || 0} / 100</div>
          <div>正文长度：${data.extractedLength || 0}</div>
          <div>详情页候选数：${data.discoveredListingCount || 0}</div>
          <div>详情页直达：${data.isDirectListing ? "是" : "否"}</div>
          <div>标题：${esc(data.title || "-")}</div>
          <div>摘要：${esc(data.metaDescription || "-")}</div>
          <div>说明：${esc(data.detail || "无")}</div>
          <div style="margin-top:8px;"><strong>提取样本</strong></div>
          <div>${esc(data.sample || "无")}</div>
        `;
      }
    } catch (error) {
      if (context === "source") setSourceLinksNotice(String(error.message || error), true);
      else setNotice(String(error.message || error), true);
    } finally {
      testFetchBtn.disabled = false;
      testFetchListBtn.disabled = false;
    }
  }

  function bindRowActions() {
    document.querySelectorAll(".status-select").forEach((element) => {
      element.addEventListener("change", async (event) => {
        try {
          await updateStatus(event.target.getAttribute("data-id"), event.target.value);
          setNotice("状态已更新");
          onListingsUpdated();
        } catch (error) {
          setNotice(String(error.message || error), true);
        }
      });
    });

    document.querySelectorAll(".source-site-input").forEach((element) => {
      element.addEventListener("change", async (event) => {
        try {
          await updateSourceSite(event.target.getAttribute("data-id"), event.target.value.trim());
          setNotice("来源已保存");
          await loadUserListings();
          onListingsUpdated();
        } catch (error) {
          setNotice(String(error.message || error), true);
        }
      });
    });

    document.querySelectorAll(".source-site-select").forEach((element) => {
      element.addEventListener("change", async (event) => {
        const id = event.target.getAttribute("data-id");
        const value = event.target.value.trim();
        const inputEl = document.querySelector(`.source-site-input[data-id="${id}"]`);
        if (inputEl) inputEl.value = value;
        try {
          await updateSourceSite(id, value);
          setNotice("来源已保存");
          await loadUserListings();
          onListingsUpdated();
        } catch (error) {
          setNotice(String(error.message || error), true);
        }
      });
    });

    document.querySelectorAll(".delete-btn").forEach((element) => {
      element.addEventListener("click", async () => {
        try {
          await deleteListing(element.getAttribute("data-id"));
          setNotice("房源已删除");
          await loadUserListings();
          onListingsUpdated();
        } catch (error) {
          setNotice(String(error.message || error), true);
        }
      });
    });
  }

  function renderTableRows(rows) {
    const totalPages = Math.max(1, Math.ceil(rows.length / pageSize));
    if (currentPage > totalPages) currentPage = totalPages;
    const start = (currentPage - 1) * pageSize;
    const pageRows = rows.slice(start, start + pageSize);

    if (!pageRows.length) {
      listingsEl.innerHTML = `<tr><td colspan="9">暂无匹配数据</td></tr>`;
      if (pageInfoEl) pageInfoEl.textContent = `第 ${currentPage} / ${totalPages} 页`;
      if (prevPageBtnEl) prevPageBtnEl.disabled = currentPage <= 1;
      if (nextPageBtnEl) nextPageBtnEl.disabled = currentPage >= totalPages;
      return;
    }

    listingsEl.innerHTML = pageRows
      .map((item) => {
        const rentText = item.rentMonthly ? `¥${item.rentMonthly}` : "未知";
        const areaText = item.areaSqm ?? "未知";
        return `
          <tr>
            <td><div class="table-title">${esc(item.title || "未命名房源")}</div><div class="table-sub">${esc(item.metroStation || "-")} ${esc(item.metroDistanceText || "")}</div></td>
            <td>${rentText}</td>
            <td>${esc(item.layout || "未知")} / ${areaText}㎡</td>
            <td>${esc(item.district || "-")} ${esc(item.bizcircle || "")}</td>
            <td>${esc(formatDateTime(item.createdAt))}</td>
            <td>${esc(item.decision || "谨慎")} / ${item.score ?? 0}<div class="table-sub">${esc(item.sourceType === "ai" ? "AI" : "手动")}</div></td>
            <td>
              <div class="source-site-editor">
                <select class="source-site-select" data-id="${item.id}">
                  ${SOURCE_SITE_OPTIONS.map((option) => {
                    const selected = option && option === (item.sourceSite || "") ? "selected" : "";
                    const label = option || "选择预设";
                    return `<option value="${esc(option)}" ${selected}>${esc(label)}</option>`;
                  }).join("")}
                </select>
                <input class="source-site-input" data-id="${item.id}" value="${esc(item.sourceSite || "")}" placeholder="也可自己填写" />
              </div>
            </td>
            <td><select data-id="${item.id}" class="status-select">${STATUS_OPTIONS.map((status) => `<option value="${status}" ${status === item.status ? "selected" : ""}>${status}</option>`).join("")}</select></td>
            <td><button class="ghost delete-btn" data-id="${item.id}">删除</button></td>
          </tr>
        `;
      })
      .join("");

    if (pageInfoEl) pageInfoEl.textContent = `第 ${currentPage} / ${totalPages} 页（共 ${rows.length} 条）`;
    if (prevPageBtnEl) prevPageBtnEl.disabled = currentPage <= 1;
    if (nextPageBtnEl) nextPageBtnEl.disabled = currentPage >= totalPages;
    bindRowActions();
  }

  function renderCardRows(rows) {
    if (!rows.length) {
      listingsEl.innerHTML = `<div class="listing">暂无数据，先录入一条试试。</div>`;
      return;
    }
    listingsEl.innerHTML = rows
      .map((item) => {
        const riskTags = (item.riskTags || []).map((tag) => `<span class="tag">风险:${esc(tag)}</span>`).join("");
        const goodTags = (item.goodTags || []).map((tag) => `<span class="tag">优点:${esc(tag)}</span>`).join("");
        const missingTags = (item.missingInfo || []).map((tag) => `<span class="tag">缺失:${esc(tag)}</span>`).join("");
        const rentText = item.rentMonthly ? `¥${item.rentMonthly}/月` : "未知";
        return `
          <article class="listing">
            <div class="listing-top">
              <h3 class="listing-title">${esc(item.title || "未命名房源")}</h3>
              <span class="pill">${esc(item.decision || "谨慎")} · ${item.score ?? 0}分 · ${esc(item.sourceType === "ai" ? "AI" : "手动")}</span>
            </div>
            <div class="meta">
              <div>租金：${rentText} ｜ 户型：${esc(item.layout || "未知")} ｜ 面积：${item.areaSqm ?? "未知"}㎡</div>
              <div>区域：${esc(item.district || "-")} ${esc(item.bizcircle || "")} ｜ 地铁：${esc(item.metroStation || "-")} ${esc(item.metroDistanceText || "")}</div>
              <div>来源：${esc(item.sourceSite || "-")}</div>
              <div>状态：${esc(item.status || "待筛选")} ｜ 更新时间：${esc(item.updatedAt || "")}</div>
              <div>分析：${esc(item.analysis || "")}</div>
            </div>
            <div class="tags">${riskTags}${goodTags}${missingTags}</div>
            <div class="row-actions">
              <select data-id="${item.id}" class="status-select">
                ${STATUS_OPTIONS.map((status) => `<option value="${status}" ${status === item.status ? "selected" : ""}>${status}</option>`).join("")}
              </select>
              <button class="ghost delete-btn" data-id="${item.id}">删除</button>
            </div>
          </article>
        `;
      })
      .join("");
    bindRowActions();
  }

  function renderUserListings(rows = allRows) {
    const filteredRows = getFilteredRows(rows);
    if (renderMode === "table") renderTableRows(filteredRows);
    else renderCardRows(filteredRows);
  }

  async function analyzeManualListing() {
    const url = manualUrlEl.value.trim();
    const rawText = manualTextEl.value.trim();
    if (!url && !rawText) return setNotice("请至少填写房源链接或描述", true);

    analyzeBtn.disabled = true;
    saveBtn.disabled = true;
    pendingAnalyzedCandidate = null;
    renderAnalyzePreview(analyzePreviewEl, null);
    startAnalyzeProgress(Boolean(url));

    try {
      let resultData = null;
      let streamError = null;
      if (analyzePreviewEl) {
        analyzePreviewEl.style.display = "block";
        analyzePreviewEl.innerHTML = `<div><strong>执行过程日志</strong></div><div id="traceLog"></div>`;
      }
      const traceLogEl = document.getElementById("traceLog");
      await streamAnalyze({ url, rawText, save: false }, (event) => {
        if (event.type === "trace" && traceLogEl) {
          traceLogEl.innerHTML += `${esc(event.message)}<br>`;
        } else if (event.type === "result") {
          resultData = event.data;
        } else if (event.type === "error") {
          streamError = event;
        }
      });

      if (streamError) throw new Error(streamError.error || "分析失败");
      const data = resultData;
      pendingAnalyzedCandidate = {
        ...data,
        sourceUrl: url || data.sourceUrl || null,
        rawText: rawText || "",
        sourceType: "manual"
      };
      const lowConfidence = isLowConfidenceAnalysis(pendingAnalyzedCandidate);
      saveBtn.disabled = lowConfidence;
      renderAnalyzePreview(analyzePreviewEl, pendingAnalyzedCandidate);
      setNotice(
        lowConfidence
          ? "AI分析结果可信度低，请补充更完整的房源文案或页面正文后重试"
          : `AI分析完成：${data.title || "未命名房源"}，请确认后保存`,
        lowConfidence
      );
    } catch (error) {
      const message = String(error.message || error);
      if (message.includes("无法自动读取网页内容") || message.includes("自动抓取失败")) {
        setNotice(toManualPasteGuidance(), true);
      } else {
        setNotice(message, true);
      }
    } finally {
      stopAnalyzeProgress();
      analyzeBtn.disabled = false;
    }
  }

  async function saveAnalyzedListing() {
    if (!pendingAnalyzedCandidate) return setNotice("请先进行 AI 分析", true);
    saveBtn.disabled = true;
    setNotice("正在保存分析结果...");
    try {
      const data = await fetchJsonSafe("/api/rental/candidates", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ...pendingAnalyzedCandidate, sourceType: "manual" })
      });
      setNotice(`已保存：${data.title || "未命名房源"}`);
      manualTextEl.value = "";
      manualUrlEl.value = "";
      pendingAnalyzedCandidate = null;
      renderAnalyzePreview(analyzePreviewEl, null);
      await loadUserListings();
      onListingsUpdated();
    } catch (error) {
      setNotice(String(error.message || error), true);
      saveBtn.disabled = false;
    }
  }

  analyzeBtn.addEventListener("click", analyzeManualListing);
  saveBtn.addEventListener("click", saveAnalyzedListing);
  testFetchBtn.addEventListener("click", () => testFetchFriendliness("", "manual"));
  testFetchListBtn.addEventListener("click", () => testFetchFriendliness("", "source"));
  saveSourceHomeLinksBtnEl.addEventListener("click", () => saveSourceLinks("home"));
  discoverSourceQueryLinksBtnEl.addEventListener("click", discoverQuerySeedLinks);
  autoAnalyzeSourcesBtnEl.addEventListener("click", async () => {
    autoAnalyzeSourcesBtnEl.disabled = true;
    setSourceLinksNotice("正在抓取官网链接并自动分析代表房源...");
    try {
      const data = await fetchJsonSafe("/api/rental/auto-analyze-sources", {
        method: "POST",
        headers: { "Content-Type": "application/json" }
      });
      setSourceLinksNotice(
        `自动分析完成：发现 ${data.crawledCount || 0} 条详情链接，分析 ${data.analyzedCount || 0} 条，入库 ${data.savedCount || 0} 条代表房源`
      );
      await loadUserListings();
      onListingsUpdated();
    } catch (error) {
      setSourceLinksNotice(String(error.message || error), true);
    } finally {
      autoAnalyzeSourcesBtnEl.disabled = false;
    }
  });
  refreshBtn.addEventListener("click", loadUserListings);

  [filterKeywordEl, filterStatusEl, filterDecisionEl, filterLayoutEl, filterPriceRangeEl, sortByEl]
    .filter(Boolean)
    .forEach((element) => {
      element.addEventListener("input", () => {
        currentPage = 1;
        renderUserListings(allRows);
      });
      element.addEventListener("change", () => {
        currentPage = 1;
        renderUserListings(allRows);
      });
    });

  if (prevPageBtnEl) {
    prevPageBtnEl.addEventListener("click", () => {
      if (currentPage <= 1) return;
      currentPage -= 1;
      renderUserListings(allRows);
    });
  }

  if (nextPageBtnEl) {
    nextPageBtnEl.addEventListener("click", () => {
      currentPage += 1;
      renderUserListings(allRows);
    });
  }

  loadUserListings().catch((error) => setNotice(String(error.message || error), true));
  loadSourceLinks().catch((error) => setSourceLinksNotice(String(error.message || error), true));
  return { loadUserListings };
}

export function initLocationManager(options = {}) {
  const companyRawInputEl = document.getElementById(options.companyRawInputId || "companyRawInput");
  const addCompanyBtn = document.getElementById(options.addCompanyBtnId || "addCompanyBtn");
  const refreshCompanyBtn = document.getElementById(options.refreshCompanyBtnId || "refreshCompanyBtn");
  const companyListEl = document.getElementById(options.companyListId || "companyList");
  const noticeEl = document.getElementById(options.noticeId || "notice");
  const companyCandidatePanelEl = document.getElementById(options.companyCandidatePanelId || "companyCandidatePanel");
  if (!companyRawInputEl || !addCompanyBtn || !refreshCompanyBtn || !companyListEl || !noticeEl) {
    return null;
  }

  const setNotice = createNoticeHandler(noticeEl);
  const onLocationsUpdated = options.onLocationsUpdated || (() => {});

  function hideCompanyCandidates() {
    if (!companyCandidatePanelEl) return;
    companyCandidatePanelEl.style.display = "none";
    companyCandidatePanelEl.innerHTML = "";
  }

  function renderCompanyLocations(rows = []) {
    if (!rows.length) {
      companyListEl.innerHTML = `<div class="listing">暂无位置，先添加一条试试。</div>`;
      return;
    }
    companyListEl.innerHTML = rows
      .map(
        (item) => `
          <article class="listing">
            <div class="listing-top"><h3 class="listing-title">${esc(item.name)}</h3><span class="pill">位置</span></div>
            <div class="meta"><div>地址：${esc(item.address)}</div></div>
            <div class="row-actions"><button class="ghost company-delete-btn" data-id="${item.id}">删除</button></div>
          </article>
        `
      )
      .join("");

    document.querySelectorAll(".company-delete-btn").forEach((element) => {
      element.addEventListener("click", async () => {
        try {
          await fetchJsonSafe(`/api/company/locations/${element.getAttribute("data-id")}`, { method: "DELETE" });
          setNotice("位置已删除");
          await loadCompanyLocations();
          onLocationsUpdated();
        } catch (error) {
          setNotice(String(error.message || error), true);
        }
      });
    });
  }

  async function loadCompanyLocations() {
    const data = await fetchJsonSafe("/api/company/locations");
    renderCompanyLocations(data);
  }

  async function addCompanyLocationByAi() {
    const input = companyRawInputEl.value.trim();
    if (!input) return setNotice("请先填写公司信息文本", true);

    addCompanyBtn.disabled = true;
    setNotice("正在高德地图解析位置（失败将回退AI）...");
    hideCompanyCandidates();
    try {
      const resolved = await fetchJsonSafe("/api/company/resolve-candidates", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ input })
      });
      const candidates = Array.isArray(resolved?.candidates) ? resolved.candidates : [];
      if (!candidates.length) throw new Error("未解析到可用地址候选");

      const saveChosenCandidate = async (candidate) => {
        const saved = await fetchJsonSafe("/api/company/locations", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            name: resolved.companyName || input,
            address: candidate.address
          })
        });
        companyRawInputEl.value = "";
        setNotice(`位置已添加：${saved.name}（${candidate.source || "候选"}）`);
        hideCompanyCandidates();
        await loadCompanyLocations();
        onLocationsUpdated();
      };

      if (candidates.length === 1) {
        await saveChosenCandidate(candidates[0]);
      } else if (companyCandidatePanelEl) {
        companyCandidatePanelEl.style.display = "block";
        companyCandidatePanelEl.innerHTML = `
          <div><strong>识别到多个地址候选，请选择一条保存：</strong></div>
          <div style="margin-top:8px;display:grid;gap:8px;">
            ${candidates
              .map(
                (item, index) => `
                  <button type="button" class="ghost company-candidate-btn" data-index="${index}">
                    #${index + 1} ${esc(item.address)}（${esc(item.source || "候选")}）
                  </button>
                `
              )
              .join("")}
          </div>
        `;
        companyCandidatePanelEl.querySelectorAll(".company-candidate-btn").forEach((element) => {
          element.addEventListener("click", async () => {
            const chosen = candidates[Number(element.getAttribute("data-index"))];
            if (!chosen) return;
            addCompanyBtn.disabled = true;
            setNotice("正在保存你选择的地址...");
            try {
              await saveChosenCandidate(chosen);
            } catch (error) {
              setNotice(toFriendlyFetchError(error), true);
            } finally {
              addCompanyBtn.disabled = false;
            }
          });
        });
        setNotice(`请从 ${candidates.length} 条候选中选择一条保存`);
      }
    } catch (error) {
      setNotice(toFriendlyFetchError(error), true);
    } finally {
      addCompanyBtn.disabled = false;
    }
  }

  addCompanyBtn.addEventListener("click", addCompanyLocationByAi);
  refreshCompanyBtn.addEventListener("click", loadCompanyLocations);
  loadCompanyLocations().catch((error) => setNotice(String(error.message || error), true));
  return { loadCompanyLocations };
}

export function initAiSettingsManager(options = {}) {
  const aiBaseUrlEl = document.getElementById("aiBaseUrl");
  const aiApiKeyEl = document.getElementById("aiApiKey");
  const aiModelEl = document.getElementById("aiModel");
  const saveSettingsBtnEl = document.getElementById("saveSettingsBtn");
  const reloadSettingsBtnEl = document.getElementById("reloadSettingsBtn");
  const settingsNoticeEl = document.getElementById("settingsNotice");
  if (!aiBaseUrlEl || !aiApiKeyEl || !aiModelEl || !saveSettingsBtnEl || !reloadSettingsBtnEl || !settingsNoticeEl) {
    return null;
  }

  const setNotice = createNoticeHandler(settingsNoticeEl);

  async function loadAiSettings() {
    try {
      const data = await fetchJsonSafe("/api/settings/ai");
      aiBaseUrlEl.value = data.baseUrl || "";
      aiApiKeyEl.value = "";
      aiApiKeyEl.placeholder = data.hasApiKey
        ? "已配置（安全原因不展示明文，留空表示保持不变）"
        : "sk-...（必填）";
      aiModelEl.value = data.model || "";
      setNotice("已读取当前 AI 设置");
    } catch (error) {
      setNotice(String(error.message || error), true);
    }
  }

  async function saveAiSettings() {
    saveSettingsBtnEl.disabled = true;
    setNotice("正在保存设置...");
    try {
      const data = await fetchJsonSafe("/api/settings/ai", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          baseUrl: aiBaseUrlEl.value.trim(),
          apiKey: aiApiKeyEl.value.trim(),
          model: aiModelEl.value.trim()
        })
      });
      aiApiKeyEl.value = "";
      aiApiKeyEl.placeholder = data.hasApiKey
        ? "已配置（安全原因不展示明文，留空表示保持不变）"
        : "sk-...（必填）";
      setNotice("AI 设置已保存，后续分析将使用新配置");
    } catch (error) {
      setNotice(String(error.message || error), true);
    } finally {
      saveSettingsBtnEl.disabled = false;
    }
  }

  saveSettingsBtnEl.addEventListener("click", saveAiSettings);
  reloadSettingsBtnEl.addEventListener("click", loadAiSettings);
  loadAiSettings();
  return { loadAiSettings };
}

export function initMetroSettingsManager(options = {}) {
  const metroSettingsNoticeEl = document.getElementById("metroSettingsNotice");
  const aiRecommendMetroBtnEl = document.getElementById("aiRecommendMetroBtn");
  const metroLineCheckboxEls = Array.from(document.querySelectorAll(".metro-line-checkbox"));
  if (!metroSettingsNoticeEl || !aiRecommendMetroBtnEl || !metroLineCheckboxEls.length) {
    return null;
  }

  const setNotice = createNoticeHandler(metroSettingsNoticeEl);
  const postMapMessage = options.postMapMessage || (() => {});

  function getSelectedMetroLineKeys() {
    return metroLineCheckboxEls.filter((element) => element.checked).map((element) => element.value);
  }

  function applyMetroLineSettings() {
    const selectedLineKeys = getSelectedMetroLineKeys();
    localStorage.setItem("metroLineSelection", JSON.stringify(selectedLineKeys));
    postMapMessage({ type: "METRO_HIGHLIGHT_SETTINGS", selectedLineKeys });
    setNotice(`已应用地铁线勾选：${selectedLineKeys.length ? selectedLineKeys.join(", ") : "无"}`);
  }

  function restoreMetroLineSettings() {
    let selected = [];
    try {
      const saved = JSON.parse(localStorage.getItem("metroLineSelection") || "[]");
      if (Array.isArray(saved)) selected = saved;
    } catch {}
    metroLineCheckboxEls.forEach((element) => {
      element.checked = selected.includes(element.value);
    });
    postMapMessage({ type: "METRO_HIGHLIGHT_SETTINGS", selectedLineKeys: selected });
  }

  aiRecommendMetroBtnEl.addEventListener("click", () => {
    setNotice("正在根据位置列表推荐地铁线...");
    postMapMessage({ type: "REQUEST_METRO_RECOMMEND" });
  });

  metroLineCheckboxEls.forEach((element) => {
    element.addEventListener("change", applyMetroLineSettings);
  });

  window.addEventListener("message", (event) => {
    if (event?.data?.type !== "METRO_RECOMMEND_RESULT") return;
    const recommended = Array.isArray(event?.data?.recommendedLineKeys)
      ? event.data.recommendedLineKeys
      : [];
    metroLineCheckboxEls.forEach((element) => {
      element.checked = recommended.includes(element.value);
    });
    applyMetroLineSettings();
    setNotice(
      `AI推荐完成：${recommended.length ? recommended.join(", ") : "未识别到附近重点线"}`,
      !recommended.length
    );
  });

  setTimeout(restoreMetroLineSettings, 500);
  return { applyMetroLineSettings, restoreMetroLineSettings, setNotice };
}
