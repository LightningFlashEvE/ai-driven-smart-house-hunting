const companyRawInputEl = document.getElementById("companyRawInput");
const addCompanyBtn = document.getElementById("addCompanyBtn");
const refreshCompanyBtn = document.getElementById("refreshCompanyBtn");
const companyListEl = document.getElementById("companyList");
const noticeEl = document.getElementById("notice");

function setNotice(text, isError = false) {
  noticeEl.textContent = text;
  noticeEl.style.color = isError ? "#f87171" : "#94a3b8";
}

function esc(text) {
  return String(text || "").replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");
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
  const response = await fetch("/api/company/locations");
  const data = await response.json();
  if (!response.ok) throw new Error(data.error || "读取位置列表失败");
  renderCompanyLocations(data);
}

async function addCompanyLocationByAi() {
  const input = companyRawInputEl.value.trim();
  if (!input) return setNotice("请先填写公司信息文本", true);

  addCompanyBtn.disabled = true;
  setNotice("正在 AI 解析公司位置...");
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
      body: JSON.stringify({ name: resolved.companyName, address: resolved.addressHint })
    });
    const saved = await saveResp.json();
    if (!saveResp.ok) throw new Error(saved.error || "保存位置失败");

    companyRawInputEl.value = "";
    setNotice(`位置已添加：${saved.name}`);
    await loadCompanyLocations();
  } catch (error) {
    setNotice(String(error.message || error), true);
  } finally {
    addCompanyBtn.disabled = false;
  }
}

addCompanyBtn.addEventListener("click", addCompanyLocationByAi);
refreshCompanyBtn.addEventListener("click", loadCompanyLocations);
loadCompanyLocations().catch((error) => setNotice(String(error.message || error), true));
