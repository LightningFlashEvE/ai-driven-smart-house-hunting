const noticeEl = document.getElementById("notice");
const listingsEl = document.getElementById("listings");
const analyzeBtn = document.getElementById("analyzeBtn");
const saveBtn = document.getElementById("saveBtn");
const refreshBtn = document.getElementById("refreshBtn");
const analyzePreviewEl = document.getElementById("analyzePreview");
const companyRawInputEl = document.getElementById("companyRawInput");
const addCompanyBtn = document.getElementById("addCompanyBtn");
const refreshCompanyBtn = document.getElementById("refreshCompanyBtn");
const companyListEl = document.getElementById("companyList");
let pendingAnalyzedCandidate = null;
let analyzeProgressTimer = null;

const STATUS_OPTIONS = ["待筛选", "已联系", "已看房", "备选", "已排除"];

function notifyMapRadarUpdated() {
  const frame = document.querySelector('.map-stage iframe');
  frame?.contentWindow?.postMessage({ type: "RADAR_DATA_UPDATED" }, "*");
}

function notifyCompanyLocationsUpdated() {
  const frame = document.querySelector(".map-stage iframe");
  frame?.contentWindow?.postMessage({ type: "COMPANY_LOCATIONS_UPDATED" }, "*");
  setTimeout(() => {
    frame?.contentWindow?.postMessage({ type: "REQUEST_METRO_RECOMMEND" }, "*");
  }, 450);
}

function setNotice(text, isError = false) {
  noticeEl.textContent = text;
  noticeEl.style.color = isError ? "#f87171" : "#94a3b8";
}

function startAnalyzeProgress(urlProvided) {
  if (analyzeProgressTimer) clearInterval(analyzeProgressTimer);
  const startedAt = Date.now();
  setNotice(urlProvided ? "步骤1/3：准备分析请求..." : "步骤1/2：准备分析请求...");
  analyzeProgressTimer = setInterval(() => {
    const elapsed = Math.floor((Date.now() - startedAt) / 1000);
    if (urlProvided) {
      if (elapsed < 3) {
        setNotice(`步骤2/3：尝试抓取网页内容中...（${elapsed}s）`);
      } else if (elapsed < 9) {
        setNotice(`步骤2/3：网页抓取处理中（必要时会切换 Playwright）...（${elapsed}s）`);
      } else {
        setNotice(`步骤3/3：AI 推理中，请稍候...（${elapsed}s）`);
      }
    } else {
      if (elapsed < 2) {
        setNotice(`步骤2/2：AI 推理中...（${elapsed}s）`);
      } else {
        setNotice(`步骤2/2：AI 仍在分析，请稍候...（${elapsed}s）`);
      }
    }
  }, 1000);
}

function stopAnalyzeProgress() {
  if (analyzeProgressTimer) {
    clearInterval(analyzeProgressTimer);
    analyzeProgressTimer = null;
  }
}

function renderAnalyzePreview(item) {
  if (!item) {
    analyzePreviewEl.style.display = "none";
    analyzePreviewEl.innerHTML = "";
    return;
  }

  const rentText = item.rentMonthly ? `¥${item.rentMonthly}/月` : "未知";
  const areaText = item.areaSqm ?? "未知";
  const extractionModeMap = {
    manual: "手动文本",
    http: "网页抓取(HTTP)",
    playwright: "网页抓取(Playwright)",
    failed: "抓取失败后回退"
  };
  const extractionMode = extractionModeMap[item?.extractionMeta?.mode] || "未知";
  const extractionNote = item?.extractionMeta?.note || "无";
  analyzePreviewEl.style.display = "block";
  analyzePreviewEl.innerHTML = `
    <div><strong>AI分析结果预览（未保存）</strong></div>
    <div>过程：${esc(extractionMode)} ｜ 说明：${esc(extractionNote)}</div>
    <div>标题：${esc(item.title || "未命名房源")}</div>
    <div>租金：${rentText} ｜ 户型：${esc(item.layout || "未知")} ｜ 面积：${areaText}㎡</div>
    <div>区域：${esc(item.district || "-")} ${esc(item.bizcircle || "")}</div>
    <div>决策：${esc(item.decision || "谨慎")} ｜ 评分：${item.score ?? 0}</div>
    <div>分析：${esc(item.analysis || "")}</div>
  `;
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

function esc(text) {
  return String(text || "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;");
}

function renderUserListings(rows = []) {
  if (!rows.length) {
    listingsEl.innerHTML = `<div class="listing">暂无数据，先录入一条试试。</div>`;
    return;
  }

  listingsEl.innerHTML = rows
    .map((item) => {
      const riskTags = (item.riskTags || []).map((t) => `<span class="tag">风险:${esc(t)}</span>`).join("");
      const goodTags = (item.goodTags || []).map((t) => `<span class="tag">优点:${esc(t)}</span>`).join("");
      const missing = (item.missingInfo || []).map((t) => `<span class="tag">缺失:${esc(t)}</span>`).join("");
      const rentText = item.rentMonthly ? `¥${item.rentMonthly}/月` : "未知";

      return `
      <article class="listing">
        <div class="listing-top">
          <h3 class="listing-title">${esc(item.title || "未命名房源")}</h3>
          <span class="pill">${esc(item.decision || "谨慎")} · ${item.score ?? 0}分</span>
        </div>
        <div class="meta">
          <div>租金：${rentText} ｜ 户型：${esc(item.layout || "未知")} ｜ 面积：${item.areaSqm ?? "未知"}㎡</div>
          <div>区域：${esc(item.district || "-")} ${esc(item.bizcircle || "")} ｜ 地铁：${esc(item.metroStation || "-")} ${esc(item.metroDistanceText || "")}</div>
          <div>状态：${esc(item.status || "待筛选")} ｜ 更新时间：${esc(item.updatedAt || "")}</div>
          <div>分析：${esc(item.analysis || "")}</div>
        </div>
        <div class="tags">${riskTags}${goodTags}${missing}</div>
        <div class="row-actions">
          <select data-id="${item.id}" class="status-select">
            ${STATUS_OPTIONS.map((status) => `<option value="${status}" ${status === item.status ? "selected" : ""}>${status}</option>`).join("")}
          </select>
          <button class="ghost delete-btn" data-id="${item.id}">删除</button>
        </div>
      </article>`;
    })
    .join("");

  bindRowActions();
}

async function loadUserListings() {
  const response = await fetch("/api/rental/candidates");
  const data = await response.json();
  renderUserListings(data);
}

async function analyzeManualListing() {
  const url = document.getElementById("manualUrl").value.trim();
  const rawText = document.getElementById("manualText").value.trim();

  if (!url && !rawText) {
    setNotice("请至少填写房源链接或描述", true);
    return;
  }

  analyzeBtn.disabled = true;
  saveBtn.disabled = true;
  pendingAnalyzedCandidate = null;
  renderAnalyzePreview(null);
  startAnalyzeProgress(Boolean(url));

  try {
    const response = await fetch("/api/rental/analyze", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ url, rawText, save: false })
    });

    const data = await response.json();
    if (!response.ok) {
      throw new Error(data.error || "分析失败");
    }

    pendingAnalyzedCandidate = {
      ...data,
      sourceUrl: url || data.sourceUrl || null,
      rawText: rawText || ""
    };
    const lowConfidence = isLowConfidenceAnalysis(pendingAnalyzedCandidate);
    saveBtn.disabled = lowConfidence;
    renderAnalyzePreview(pendingAnalyzedCandidate);
    if (lowConfidence) {
      setNotice("AI分析结果可信度低（疑似网页访问受限），请补充房源描述后重新分析", true);
    } else {
      setNotice(`AI分析完成：${data.title || "未命名房源"}，请确认后保存`);
    }
  } catch (error) {
    setNotice(String(error.message || error), true);
  } finally {
    stopAnalyzeProgress();
    analyzeBtn.disabled = false;
  }
}

async function saveAnalyzedListing() {
  if (!pendingAnalyzedCandidate) {
    setNotice("请先进行 AI 分析", true);
    return;
  }

  saveBtn.disabled = true;
  setNotice("正在保存分析结果...");
  try {
    const response = await fetch("/api/rental/candidates", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(pendingAnalyzedCandidate)
    });
    const data = await response.json();
    if (!response.ok) {
      throw new Error(data.error || "保存失败");
    }

    setNotice(`已保存：${data.title || "未命名房源"}`);
    document.getElementById("manualText").value = "";
    document.getElementById("manualUrl").value = "";
    pendingAnalyzedCandidate = null;
    renderAnalyzePreview(null);
    await loadUserListings();
    notifyMapRadarUpdated();
  } catch (error) {
    setNotice(String(error.message || error), true);
    saveBtn.disabled = false;
  }
}

async function updateStatus(id, status) {
  const response = await fetch(`/api/rental/candidates/${id}/status`, {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ status })
  });
  const data = await response.json();
  if (!response.ok) throw new Error(data.error || "状态更新失败");
}

async function deleteListing(id) {
  const response = await fetch(`/api/rental/candidates/${id}`, { method: "DELETE" });
  const data = await response.json();
  if (!response.ok) throw new Error(data.error || "删除失败");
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
        <div class="listing-top">
          <h3 class="listing-title">${esc(item.name)}</h3>
          <span class="pill">位置</span>
        </div>
        <div class="meta">
          <div>地址：${esc(item.address)}</div>
        </div>
        <div class="row-actions">
          <button class="ghost company-delete-btn" data-id="${item.id}">删除</button>
        </div>
      </article>
    `
    )
    .join("");

  document.querySelectorAll(".company-delete-btn").forEach((el) => {
    el.addEventListener("click", async () => {
      const id = el.getAttribute("data-id");
      try {
        const response = await fetch(`/api/company/locations/${id}`, { method: "DELETE" });
        const data = await response.json();
        if (!response.ok) throw new Error(data.error || "删除位置失败");
        setNotice("位置已删除");
        await loadCompanyLocations();
        notifyCompanyLocationsUpdated();
      } catch (error) {
        setNotice(String(error.message || error), true);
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

async function addCompanyLocationByAi() {
  const input = companyRawInputEl.value.trim();
  if (!input) {
    setNotice("请先填写公司信息文本", true);
    return;
  }
  addCompanyBtn.disabled = true;
  setNotice("正在高德地图解析位置（失败将回退AI）...");
  try {
    const resolveResp = await fetch("/api/company/resolve", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ input })
    });
    const resolved = await resolveResp.json();
    if (!resolveResp.ok) throw new Error(resolved.error || "AI 解析失败");

    const saveResp = await fetch("/api/company/locations", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        name: resolved.companyName,
        address: resolved.preciseAddress || resolved.addressHint
      })
    });
    const saved = await saveResp.json();
    if (!saveResp.ok) throw new Error(saved.error || "保存位置失败");

    companyRawInputEl.value = "";
    const sourceText = resolved.source === "amap_direct" ? "高德直出" : "AI回退";
    setNotice(`位置已添加：${saved.name}（${sourceText}）`);
    await loadCompanyLocations();
    notifyCompanyLocationsUpdated();
  } catch (error) {
    setNotice(String(error.message || error), true);
  } finally {
    addCompanyBtn.disabled = false;
  }
}

function bindRowActions() {
  document.querySelectorAll(".status-select").forEach((el) => {
    el.addEventListener("change", async (event) => {
      const id = event.target.getAttribute("data-id");
      const status = event.target.value;
      try {
        await updateStatus(id, status);
        setNotice("状态已更新");
        notifyMapRadarUpdated();
      } catch (error) {
        setNotice(String(error.message || error), true);
      }
    });
  });

  document.querySelectorAll(".delete-btn").forEach((el) => {
    el.addEventListener("click", async () => {
      const id = el.getAttribute("data-id");
      try {
        await deleteListing(id);
        setNotice("房源已删除");
        await loadUserListings();
        notifyMapRadarUpdated();
      } catch (error) {
        setNotice(String(error.message || error), true);
      }
    });
  });
}

analyzeBtn.addEventListener("click", analyzeManualListing);
saveBtn.addEventListener("click", saveAnalyzedListing);
refreshBtn.addEventListener("click", loadUserListings);
addCompanyBtn.addEventListener("click", addCompanyLocationByAi);
refreshCompanyBtn.addEventListener("click", loadCompanyLocations);

loadUserListings().catch((error) => setNotice(String(error.message || error), true));
loadCompanyLocations().catch((error) => setNotice(String(error.message || error), true));
