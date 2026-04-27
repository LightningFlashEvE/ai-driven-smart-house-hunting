const companyRawInputEl = document.getElementById("companyRawInput");
const addCompanyBtn = document.getElementById("addCompanyBtn");
const refreshCompanyBtn = document.getElementById("refreshCompanyBtn");
const companyListEl = document.getElementById("companyList");
const noticeEl = document.getElementById("notice");
const companyCandidatePanelEl = document.getElementById("companyCandidatePanel");

function setNotice(text, isError = false) {
  noticeEl.textContent = text;
  noticeEl.style.color = isError ? "#f87171" : "#94a3b8";
}

function esc(text) {
  return String(text || "").replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");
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
        <div class="listing-top">
          <h3 class="listing-title">${esc(item.name)}</h3>
          <span class="pill">位置</span>
        </div>
        <div class="meta"><div>地址：${esc(item.address)}</div></div>
        <div class="row-actions">
          <button class="ghost company-delete-btn" data-id="${item.id}">删除</button>
        </div>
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
        setNotice("位置已删除");
        await loadCompanyLocations();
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
