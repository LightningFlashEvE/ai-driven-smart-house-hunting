import {
  initAiSettingsManager,
  initLocationManager,
  initMetroSettingsManager,
  initRentalManager
} from "./manage-core.js";

function postMapMessage(payload) {
  const frame = document.querySelector(".map-stage iframe");
  frame?.contentWindow?.postMessage(payload, "*");
}

function notifyMap(type) {
  postMapMessage({ type });
}

function handleLocationsUpdated() {
  notifyMap("COMPANY_LOCATIONS_UPDATED");
  const metroNoticeEl = document.getElementById("metroSettingsNotice");
  if (metroNoticeEl) {
    metroNoticeEl.textContent = "位置已更新，正在自动执行 AI 推荐勾选...";
    metroNoticeEl.style.color = "#94a3b8";
  }
  setTimeout(() => {
    postMapMessage({ type: "REQUEST_METRO_RECOMMEND" });
  }, 450);
}

initRentalManager({
  onListingsUpdated: () => notifyMap("RADAR_DATA_UPDATED")
});

initLocationManager({
  noticeId: "locationNotice",
  onLocationsUpdated: handleLocationsUpdated
});

initAiSettingsManager({
  onListingsUpdated: () => notifyMap("RADAR_DATA_UPDATED")
});
initMetroSettingsManager({
  postMapMessage
});
