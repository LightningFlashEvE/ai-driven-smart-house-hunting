// Embedded rental + location management on main page
const noticeEl = document.getElementById("notice");
const locationNoticeEl = document.getElementById("locationNotice");
const listingsEl = document.getElementById("listings");
const analyzeBtn = document.getElementById("analyzeBtn");
const saveBtn = document.getElementById("saveBtn");
const refreshBtn = document.getElementById("refreshBtn");
const analyzePreviewEl = document.getElementById("analyzePreview");
const companyRawInputEl = document.getElementById("companyRawInput");
const addCompanyBtn = document.getElementById("addCompanyBtn");
const refreshCompanyBtn = document.getElementById("refreshCompanyBtn");
const companyListEl = document.getElementById("companyList");
const companyCandidatePanelEl = document.getElementById("companyCandidatePanel");
const aiBaseUrlEl = document.getElementById("aiBaseUrl");
const aiApiKeyEl = document.getElementById("aiApiKey");
const aiModelEl = document.getElementById("aiModel");
const saveSettingsBtnEl = document.getElementById("saveSettingsBtn");
const reloadSettingsBtnEl = document.getElementById("reloadSettingsBtn");
const settingsNoticeEl = document.getElementById("settingsNotice");
const metroSettingsNoticeEl = document.getElementById("metroSettingsNotice");
const metroLineCheckboxEls = Array.from(document.querySelectorAll(".metro-line-checkbox"));
const aiRecommendMetroBtnEl = document.getElementById("aiRecommendMetroBtn");
const DEFAULT_ALL_METRO_LINES = [
  "line1","line2","line3","line4","line5","line6","line7","line8",
  "line9","line10","line11","line12","line13","line14","line16","line20"
];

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
const PAGE_SIZE = 10;
const STATUS_OPTIONS = ["待筛选", "已联系", "已看房", "备选", "已排除"];
function formatDateTime(input) {
  if (!input) return "-";
  const d = new Date(input);
  if (Number.isNaN(d.getTime())) return "-";
  return d.toLocaleString("zh-CN", { hour12: false });
}

function esc(text) {
  return String(text || "").replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");
}
function setNotice(text, isError = false) {
  noticeEl.textContent = text;
  noticeEl.style.color = isError ? "#f87171" : "#94a3b8";
}
function setLocationNotice(text, isError = false) {
  locationNoticeEl.textContent = text;
  locationNoticeEl.style.color = isError ? "#f87171" : "#94a3b8";
}
function hideCompanyCandidates() {
  if (!companyCandidatePanelEl) return;
  companyCandidatePanelEl.style.display = "none";
  companyCandidatePanelEl.innerHTML = "";
}
function setSettingsNotice(text, isError = false) {
  if (!settingsNoticeEl) return;
  settingsNoticeEl.textContent = text;
  settingsNoticeEl.style.color = isError ? "#f87171" : "#94a3b8";
}
function setMetroSettingsNotice(text, isError = false) {
  if (!metroSettingsNoticeEl) return;
  metroSettingsNoticeEl.textContent = text;
  metroSettingsNoticeEl.style.color = isError ? "#f87171" : "#94a3b8";
}
function toFriendlyFetchError(error) {
  const msg = String(error?.message || error || "");
  if (msg.includes("Failed to fetch") || msg.includes("NetworkError")) {
    return "无法连接后端服务（http://localhost:3000），请确认服务已启动并刷新页面重试";
  }
  return msg || "请求失败";
}
async function fetchJsonSafe(url, options = {}) {
  let response;
  try {
    response = await fetch(url, options);
  } catch (error) {
    throw new Error(toFriendlyFetchError(error));
  }
  const text = await response.text();
  let data = null;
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
function notifyMap(type) {
  const frame = document.querySelector(".map-stage iframe");
  frame?.contentWindow?.postMessage({ type }, "*");
}
function postMapMessage(payload) {
  const frame = document.querySelector(".map-stage iframe");
  frame?.contentWindow?.postMessage(payload, "*");
}
function getSelectedMetroLineKeys() {
  return metroLineCheckboxEls.filter((el) => el.checked).map((el) => el.value);
}
function applyMetroLineSettings() {
  const selectedLineKeys = getSelectedMetroLineKeys();
  localStorage.setItem("metroLineSelection", JSON.stringify(selectedLineKeys));
  postMapMessage({ type: "METRO_HIGHLIGHT_SETTINGS", selectedLineKeys });
  setMetroSettingsNotice(`已应用地铁线勾选：${selectedLineKeys.length ? selectedLineKeys.join(", ") : "无"}`);
}
function restoreMetroLineSettings() {
  let selected = [];
  try {
    const saved = JSON.parse(localStorage.getItem("metroLineSelection") || "[]");
    if (Array.isArray(saved)) selected = saved;
  } catch {}
  metroLineCheckboxEls.forEach((el) => {
    el.checked = selected.includes(el.value);
  });
  postMapMessage({ type: "METRO_HIGHLIGHT_SETTINGS", selectedLineKeys: selected });
}
function startAnalyzeProgress(urlProvided) {
  if (analyzeProgressTimer) clearInterval(analyzeProgressTimer);
  const startedAt = Date.now();
  setNotice(urlProvided ? "步骤1/3：准备分析请求..." : "步骤1/2：准备分析请求...");
  analyzeProgressTimer = setInterval(() => {
    const elapsed = Math.floor((Date.now() - startedAt) / 1000);
    if (urlProvided) {
      if (elapsed < 3) setNotice(`步骤2/3：尝试抓取网页内容中...（${elapsed}s）`);
      else if (elapsed < 9) setNotice(`步骤2/3：网页抓取处理中（必要时会切换 Playwright）...（${elapsed}s）`);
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
function isLowConfidenceAnalysis(item) {
  const titleEmpty = !item?.title || item.title === "未命名房源";
  const missingCore = !Number.isFinite(item?.rentMonthly) && !item?.layout && !Number.isFinite(item?.areaSqm) && !item?.district && !item?.bizcircle;
  const likelyBlocked =
    String(item?.analysis || "").includes("访问受限") ||
    String(item?.analysis || "").includes("无法获取房源实际信息") ||
    String(item?.extractionMeta?.note || "").includes("抓取");
  return titleEmpty && missingCore && likelyBlocked;
}
function renderAnalyzePreview(item) {
  if (!item) {
    analyzePreviewEl.style.display = "none";
    analyzePreviewEl.innerHTML = "";
    return;
  }
  const rentText = item.rentMonthly ? `¥${item.rentMonthly}/月` : "未知";
  const areaText = item.areaSqm ?? "未知";
  const extractionModeMap = { manual: "手动文本", http: "网页抓取(HTTP)", playwright: "网页抓取(Playwright)", failed: "抓取失败后回退" };
  const extractionMode = extractionModeMap[item?.extractionMeta?.mode] || "未知";
  const extractionNote = item?.extractionMeta?.note || "无";
  analyzePreviewEl.style.display = "block";
  const traceLines = (item?.trace || []).map((t) => `- ${esc(t.message)}`).join("<br>");
  analyzePreviewEl.innerHTML = `
    <div><strong>AI分析结果预览（未保存）</strong></div>
    <div>过程：${esc(extractionMode)} ｜ 说明：${esc(extractionNote)}</div>
    <div>标题：${esc(item.title || "未命名房源")}</div>
    <div>租金：${rentText} ｜ 户型：${esc(item.layout || "未知")} ｜ 面积：${areaText}㎡</div>
    <div>区域：${esc(item.district || "-")} ${esc(item.bizcircle || "")}</div>
    <div>决策：${esc(item.decision || "谨慎")} ｜ 评分：${item.score ?? 0}</div>
    <div>分析：${esc(item.analysis || "")}</div>
    <div style="margin-top:8px;"><strong>执行过程日志</strong></div>
    <div>${traceLines || "暂无过程日志"}</div>
  `;
}

function getFilteredRows(rows) {
  const keyword = filterKeywordEl.value.trim().toLowerCase();
  const status = filterStatusEl.value;
  const decision = filterDecisionEl.value;
  const layout = filterLayoutEl.value;
  const priceRange = filterPriceRangeEl.value;
  let filtered = rows.filter((item) => {
    if (status && item.status !== status) return false;
    if (decision && item.decision !== decision) return false;
    if (layout && item.layout !== layout) return false;
    if (priceRange) {
      const [min, max] = priceRange.split("-").map(Number);
      const rent = Number(item.rentMonthly || 0);
      if (!(rent >= min && rent <= max)) return false;
    }
    if (keyword) {
      const haystack = [item.title, item.district, item.bizcircle, item.metroStation, item.analysis].filter(Boolean).join(" ").toLowerCase();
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
    return direction === "asc" ? Number(av || 0) - Number(bv || 0) : Number(bv || 0) - Number(av || 0);
  });
  return filtered;
}
function bindRowActions() {
  document.querySelectorAll(".status-select").forEach((el) => {
    el.addEventListener("change", async (event) => {
      const id = event.target.getAttribute("data-id");
      try {
        const response = await fetch(`/api/rental/candidates/${id}/status`, {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ status: event.target.value })
        });
        const data = await response.json();
        if (!response.ok) throw new Error(data.error || "状态更新失败");
        setNotice("状态已更新");
        notifyMap("RADAR_DATA_UPDATED");
      } catch (error) {
        setNotice(String(error.message || error), true);
      }
    });
  });
  document.querySelectorAll(".delete-btn").forEach((el) => {
    el.addEventListener("click", async () => {
      const id = el.getAttribute("data-id");
      try {
        const response = await fetch(`/api/rental/candidates/${id}`, { method: "DELETE" });
        const data = await response.json();
        if (!response.ok) throw new Error(data.error || "删除失败");
        setNotice("房源已删除");
        await loadUserListings();
        notifyMap("RADAR_DATA_UPDATED");
      } catch (error) {
        setNotice(String(error.message || error), true);
      }
    });
  });
}
function renderUserListings(rows = allRows) {
  const filtered = getFilteredRows(rows);
  const totalPages = Math.max(1, Math.ceil(filtered.length / PAGE_SIZE));
  if (currentPage > totalPages) currentPage = totalPages;
  const start = (currentPage - 1) * PAGE_SIZE;
  const pageRows = filtered.slice(start, start + PAGE_SIZE);
  if (!pageRows.length) {
    listingsEl.innerHTML = `<tr><td colspan="8">暂无匹配数据</td></tr>`;
    pageInfoEl.textContent = `第 ${currentPage} / ${totalPages} 页`;
    prevPageBtnEl.disabled = currentPage <= 1;
    nextPageBtnEl.disabled = currentPage >= totalPages;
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
        <td>${esc(item.decision || "谨慎")} / ${item.score ?? 0}</td>
        <td><select data-id="${item.id}" class="status-select">${STATUS_OPTIONS.map((status) => `<option value="${status}" ${status === item.status ? "selected" : ""}>${status}</option>`).join("")}</select></td>
        <td><button class="ghost delete-btn" data-id="${item.id}">删除</button></td>
      </tr>`;
    })
    .join("");
  pageInfoEl.textContent = `第 ${currentPage} / ${totalPages} 页（共 ${filtered.length} 条）`;
  prevPageBtnEl.disabled = currentPage <= 1;
  nextPageBtnEl.disabled = currentPage >= totalPages;
  bindRowActions();
}
async function loadUserListings() {
  const response = await fetch("/api/rental/candidates");
  const data = await response.json();
  allRows = Array.isArray(data) ? data : [];
  renderUserListings(allRows);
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
      </article>`
    )
    .join("");
  document.querySelectorAll(".company-delete-btn").forEach((el) => {
    el.addEventListener("click", async () => {
      const id = el.getAttribute("data-id");
      try {
        const response = await fetch(`/api/company/locations/${id}`, { method: "DELETE" });
        const data = await response.json();
        if (!response.ok) throw new Error(data.error || "删除位置失败");
        setLocationNotice("位置已删除");
        await loadCompanyLocations();
        notifyMap("COMPANY_LOCATIONS_UPDATED");
      } catch (error) {
        setLocationNotice(String(error.message || error), true);
      }
    });
  });
}
async function loadCompanyLocations() {
  const response = await fetch("/api/company/locations");
  const data = await response.json();
  if (!response.ok) throw new Error(data.error || "读取位置列表失败");
  renderCompanyLocations(data);
}
async function loadAiSettings() {
  if (!aiBaseUrlEl || !aiApiKeyEl || !aiModelEl) return;
  try {
    const response = await fetch("/api/settings/ai");
    const data = await response.json();
    if (!response.ok) throw new Error(data.error || "读取 AI 设置失败");
    aiBaseUrlEl.value = data.baseUrl || "";
    aiApiKeyEl.value = "";
    aiApiKeyEl.placeholder = data.hasApiKey
      ? "已配置（安全原因不展示明文，留空表示保持不变）"
      : "sk-...（必填）";
    aiModelEl.value = data.model || "";
    setSettingsNotice("已读取当前 AI 设置");
  } catch (error) {
    setSettingsNotice(String(error.message || error), true);
  }
}
async function saveAiSettings() {
  if (!aiBaseUrlEl || !aiApiKeyEl || !aiModelEl) return;
  saveSettingsBtnEl.disabled = true;
  setSettingsNotice("正在保存设置...");
  try {
    const payload = {
      baseUrl: aiBaseUrlEl.value.trim(),
      apiKey: aiApiKeyEl.value.trim(),
      model: aiModelEl.value.trim()
    };
    const response = await fetch("/api/settings/ai", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload)
    });
    const data = await response.json();
    if (!response.ok) throw new Error(data.error || "保存 AI 设置失败");
    aiApiKeyEl.value = "";
    aiApiKeyEl.placeholder = data.hasApiKey
      ? "已配置（安全原因不展示明文，留空表示保持不变）"
      : "sk-...（必填）";
    setSettingsNotice("AI 设置已保存，后续分析将使用新配置");
  } catch (error) {
    setSettingsNotice(String(error.message || error), true);
  } finally {
    saveSettingsBtnEl.disabled = false;
  }
}

analyzeBtn.addEventListener("click", async () => {
  const url = document.getElementById("manualUrl").value.trim();
  const rawText = document.getElementById("manualText").value.trim();
  if (!url && !rawText) return setNotice("请至少填写房源链接或描述", true);
  analyzeBtn.disabled = true;
  saveBtn.disabled = true;
  pendingAnalyzedCandidate = null;
  renderAnalyzePreview(null);
  startAnalyzeProgress(Boolean(url));
  try {
    let resultData = null;
    let streamError = null;
    analyzePreviewEl.style.display = "block";
    analyzePreviewEl.innerHTML = `<div><strong>执行过程日志</strong></div><div id="traceLog"></div>`;
    const traceLogEl = document.getElementById("traceLog");
    await streamAnalyze({ url, rawText, save: false }, (evt) => {
      if (evt.type === "trace") {
        traceLogEl.innerHTML += `${esc(evt.message)}<br>`;
      } else if (evt.type === "result") {
        resultData = evt.data;
      } else if (evt.type === "error") {
        streamError = evt;
      }
    });
    if (streamError) throw new Error(streamError.error || "分析失败");
    const data = resultData;
    pendingAnalyzedCandidate = { ...data, sourceUrl: url || data.sourceUrl || null, rawText: rawText || "" };
    const lowConfidence = isLowConfidenceAnalysis(pendingAnalyzedCandidate);
    saveBtn.disabled = lowConfidence;
    renderAnalyzePreview(pendingAnalyzedCandidate);
    setNotice(lowConfidence ? "AI分析结果可信度低，请补充描述后重试" : `AI分析完成：${data.title || "未命名房源"}，请确认后保存`, lowConfidence);
  } catch (error) {
    setNotice(String(error.message || error), true);
    try {
      const errData = JSON.parse(error.message || "{}");
      if (Array.isArray(errData.trace)) {
        analyzePreviewEl.style.display = "block";
        analyzePreviewEl.innerHTML = `<div><strong>执行过程日志</strong></div><div>${errData.trace
          .map((t) => `- ${esc(t.message)}`)
          .join("<br>")}</div>`;
      }
    } catch {}
  } finally {
    stopAnalyzeProgress();
    analyzeBtn.disabled = false;
  }
});
saveBtn.addEventListener("click", async () => {
  if (!pendingAnalyzedCandidate) return setNotice("请先进行 AI 分析", true);
  saveBtn.disabled = true;
  setNotice("正在保存分析结果...");
  try {
    const response = await fetch("/api/rental/candidates", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(pendingAnalyzedCandidate)
    });
    const data = await response.json();
    if (!response.ok) throw new Error(data.error || "保存失败");
    setNotice(`已保存：${data.title || "未命名房源"}`);
    document.getElementById("manualText").value = "";
    document.getElementById("manualUrl").value = "";
    pendingAnalyzedCandidate = null;
    renderAnalyzePreview(null);
    await loadUserListings();
    notifyMap("RADAR_DATA_UPDATED");
  } catch (error) {
    setNotice(String(error.message || error), true);
    saveBtn.disabled = false;
  }
});
refreshBtn.addEventListener("click", loadUserListings);
addCompanyBtn.addEventListener("click", async () => {
  const input = companyRawInputEl.value.trim();
  if (!input) return setLocationNotice("请先填写公司信息文本", true);
  addCompanyBtn.disabled = true;
  setLocationNotice("正在高德地图解析位置（失败将回退AI）...");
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
      setLocationNotice(`位置已添加：${saved.name}（${candidate.source || "候选"}）`);
      hideCompanyCandidates();
      await loadCompanyLocations();
      notifyMap("COMPANY_LOCATIONS_UPDATED");
      setMetroSettingsNotice("位置已更新，正在自动执行 AI 推荐勾选...");
      setTimeout(() => {
        postMapMessage({ type: "REQUEST_METRO_RECOMMEND" });
      }, 450);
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
              (item, idx) => `
              <button type="button" class="ghost company-candidate-btn" data-index="${idx}">
                #${idx + 1} ${esc(item.address)}（${esc(item.source || "候选")}）
              </button>
            `
            )
            .join("")}
        </div>
      `;
      companyCandidatePanelEl.querySelectorAll(".company-candidate-btn").forEach((el) => {
        el.addEventListener("click", async () => {
          const idx = Number(el.getAttribute("data-index"));
          const chosen = candidates[idx];
          if (!chosen) return;
          addCompanyBtn.disabled = true;
          setLocationNotice("正在保存你选择的地址...");
          try {
            await saveChosenCandidate(chosen);
          } catch (error) {
            setLocationNotice(toFriendlyFetchError(error), true);
          } finally {
            addCompanyBtn.disabled = false;
          }
        });
      });
      setLocationNotice(`请从 ${candidates.length} 条候选中选择一条保存`);
    }
  } catch (error) {
    setLocationNotice(toFriendlyFetchError(error), true);
  } finally {
    addCompanyBtn.disabled = false;
  }
});
refreshCompanyBtn.addEventListener("click", loadCompanyLocations);
if (saveSettingsBtnEl) saveSettingsBtnEl.addEventListener("click", saveAiSettings);
if (reloadSettingsBtnEl) reloadSettingsBtnEl.addEventListener("click", loadAiSettings);
if (aiRecommendMetroBtnEl) {
  aiRecommendMetroBtnEl.addEventListener("click", () => {
    setMetroSettingsNotice("正在根据位置列表推荐地铁线...");
    postMapMessage({ type: "REQUEST_METRO_RECOMMEND" });
  });
}
metroLineCheckboxEls.forEach((el) => {
  el.addEventListener("change", applyMetroLineSettings);
});
window.addEventListener("message", (event) => {
  if (event?.data?.type !== "METRO_RECOMMEND_RESULT") return;
  const recommended = Array.isArray(event?.data?.recommendedLineKeys) ? event.data.recommendedLineKeys : [];
  metroLineCheckboxEls.forEach((el) => {
    el.checked = recommended.includes(el.value);
  });
  applyMetroLineSettings();
  setMetroSettingsNotice(
    `AI推荐完成：${recommended.length ? recommended.join(", ") : "未识别到附近重点线"}`,
    !recommended.length
  );
});

[filterKeywordEl, filterStatusEl, filterDecisionEl, filterLayoutEl, filterPriceRangeEl, sortByEl].forEach((el) => {
  el.addEventListener("input", () => {
    currentPage = 1;
    renderUserListings(allRows);
  });
  el.addEventListener("change", () => {
    currentPage = 1;
    renderUserListings(allRows);
  });
});
prevPageBtnEl.addEventListener("click", () => {
  if (currentPage <= 1) return;
  currentPage -= 1;
  renderUserListings(allRows);
});
nextPageBtnEl.addEventListener("click", () => {
  currentPage += 1;
  renderUserListings(allRows);
});

loadUserListings().catch((error) => setNotice(String(error.message || error), true));
loadCompanyLocations().catch((error) => setLocationNotice(String(error.message || error), true));
loadAiSettings();
setTimeout(restoreMetroLineSettings, 500);
