// State
let isSyncing = false;

const syncBtn = document.getElementById("syncBtn");
const stopBtn = document.getElementById("stopBtn");
const statusText = document.getElementById("statusText");
const statusIcon = document.getElementById("statusIcon");
const statusDot = document.getElementById("statusDot");
const progressBar = document.getElementById("progressBar");
const progressFill = document.getElementById("progressFill");
const statSynced = document.getElementById("statSynced");
const statBatch = document.getElementById("statBatch");
const statTotal = document.getElementById("statTotal");
const dashUrlInput = document.getElementById("dashUrl");
const delayInput = document.getElementById("delay");
const batchSizeInput = document.getElementById("batchSize");
const openDash = document.getElementById("openDash");

// Load saved settings
chrome.storage.local.get(["dashUrl", "delay", "batchSize", "lastStats"], (data) => {
  if (data.dashUrl) dashUrlInput.value = data.dashUrl;
  if (data.delay) delayInput.value = data.delay;
  if (data.batchSize) batchSizeInput.value = data.batchSize;
  if (data.lastStats) {
    statSynced.textContent = data.lastStats.synced || 0;
    statTotal.textContent = data.lastStats.total || "—";
  }
});

// Save settings on change
[dashUrlInput, delayInput, batchSizeInput].forEach((el) => {
  el.addEventListener("change", saveSettings);
});

function saveSettings() {
  chrome.storage.local.set({
    dashUrl: dashUrlInput.value,
    delay: parseInt(delayInput.value),
    batchSize: parseInt(batchSizeInput.value),
  });
}

openDash.addEventListener("click", (e) => {
  e.preventDefault();
  chrome.tabs.create({ url: dashUrlInput.value });
});

// Listen for messages from background
chrome.runtime.onMessage.addListener((msg) => {
  if (msg.type === "SYNC_PROGRESS") {
    updateProgress(msg);
  } else if (msg.type === "SYNC_DONE") {
    onSyncDone(msg);
  } else if (msg.type === "SYNC_ERROR") {
    onSyncError(msg.error);
  }
});

// Check if sync is in progress when popup opens
chrome.runtime.sendMessage({ type: "GET_STATUS" }, (res) => {
  if (res && res.syncing) {
    isSyncing = true;
    setUIState("syncing");
    if (res.progress) updateProgress(res.progress);
  }
});

syncBtn.addEventListener("click", async () => {
  if (isSyncing) return;

  const dashUrl = dashUrlInput.value.trim();
  const delay = parseInt(delayInput.value) || 3000;
  const batchSize = parseInt(batchSizeInput.value) || 20;

  saveSettings();

  // Check dashboard is reachable
  try {
    const test = await fetch(`${dashUrl}/api/bookmarks?limit=1`);
    if (!test.ok) throw new Error("Dashboard returned error");
    statusDot.classList.add("connected");
  } catch {
    setStatus("error", "⚠️", `Cannot reach dashboard at ${dashUrl}`);
    return;
  }

  // Tell background to start sync
  isSyncing = true;
  setUIState("syncing");
  setStatus("syncing", "⏳", "Opening X bookmarks...");
  statSynced.textContent = "0";
  statBatch.textContent = "0";
  statTotal.textContent = "—";

  chrome.runtime.sendMessage({
    type: "START_SYNC",
    config: { dashUrl, delay, batchSize },
  });
});

stopBtn.addEventListener("click", () => {
  chrome.runtime.sendMessage({ type: "STOP_SYNC" });
  isSyncing = false;
  setUIState("idle");
  setStatus("idle", "🛑", "Stopped by user");
});

function updateProgress(msg) {
  isSyncing = true;
  setUIState("syncing");
  setStatus("syncing", "⏳", msg.message || "Syncing...");
  statSynced.textContent = msg.synced ?? statSynced.textContent;
  statBatch.textContent = msg.batch ?? statBatch.textContent;
  if (msg.total) statTotal.textContent = msg.total;

  if (msg.progress !== undefined) {
    progressBar.classList.add("visible");
    progressFill.style.width = `${Math.min(100, msg.progress)}%`;
  }
}

function onSyncDone(msg) {
  isSyncing = false;
  setUIState("idle");
  setStatus("done", "✅", `Done! Synced ${msg.synced} bookmarks`);
  statSynced.textContent = msg.synced;
  progressBar.classList.remove("visible");
  progressFill.style.width = "0%";
  chrome.storage.local.set({ lastStats: { synced: msg.synced, total: msg.total } });
}

function onSyncError(error) {
  isSyncing = false;
  setUIState("idle");
  setStatus("error", "⚠️", error || "An error occurred");
  progressBar.classList.remove("visible");
}

function setUIState(state) {
  if (state === "syncing") {
    syncBtn.disabled = true;
    syncBtn.textContent = "Syncing...";
    stopBtn.style.display = "block";
    progressBar.classList.add("visible");
  } else {
    syncBtn.disabled = false;
    syncBtn.textContent = "Start Sync";
    stopBtn.style.display = "none";
  }
}

function setStatus(state, icon, text) {
  statusIcon.textContent = icon;
  statusText.textContent = text;
  statusDot.className = "dot" + (state === "done" || state === "syncing" ? " connected" : "");
}
