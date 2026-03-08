// Background service worker — orchestrates sync
// NOTE: MV3 service workers are ephemeral and can be killed between events.
// We persist syncState to chrome.storage.session so it survives restarts.

let syncState = {
  syncing: false,
  tabId: null,
  config: null,
  synced: 0,
  batch: 0,
  total: null,
  stop: false,
};

let countState = {
  counting: false,
  tabId: null,
};

// Restore state from storage on startup (service worker may have been killed)
chrome.storage.session.get("syncState", (data) => {
  if (data.syncState) syncState = data.syncState;
});

function saveState() {
  chrome.storage.session.set({ syncState });
}

chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
  if (msg.type === "START_SYNC") {
    startSync(msg.config);
    sendResponse({ ok: true });
  } else if (msg.type === "STOP_SYNC") {
    syncState.stop = true;
    saveState();
    if (syncState.tabId) {
      chrome.tabs.sendMessage(syncState.tabId, { type: "XBOOK_STOP" }).catch(() => {});
    }
    sendResponse({ ok: true });
  } else if (msg.type === "GET_STATUS") {
    sendResponse({
      syncing: syncState.syncing,
      progress: syncState.syncing ? {
        synced: syncState.synced,
        batch: syncState.batch,
        total: syncState.total,
        message: "Syncing...",
      } : null,
    });
  } else if (msg.type === "START_COUNT") {
    if (!syncState.syncing && !countState.counting) startCount();
    sendResponse({ ok: true });
  } else if (msg.type === "STOP_COUNT") {
    countState.counting = false;
    if (countState.tabId) {
      chrome.tabs.sendMessage(countState.tabId, { type: "XBOOK_STOP" }).catch(() => {});
    }
    sendResponse({ ok: true });
  } else if (msg.type === "COUNT_UPDATE") {
    broadcast({ type: "COUNT_PROGRESS", count: msg.count });
    sendResponse({ ok: true });
  } else if (msg.type === "COUNT_DONE") {
    countState.counting = false;
    broadcast({ type: "COUNT_DONE", count: msg.count, stopped: !!msg.stopped });
    if (countState.tabId) {
      try { chrome.tabs.remove(countState.tabId); } catch {}
      countState.tabId = null;
    }
    sendResponse({ ok: true });
  } else if (msg.type === "CONTENT_BATCH") {
    // Restore state from session storage in case service worker was restarted
    chrome.storage.session.get("syncState", (data) => {
      if (data.syncState && data.syncState.config) {
        syncState = data.syncState;
      }
      handleBatch(msg.posts, msg.done, msg.total);
    });
    sendResponse({ ok: true });
  }
  return true;
});

async function startSync(config) {
  syncState = {
    syncing: true,
    config,
    synced: 0,
    batch: 0,
    total: null,
    stop: false,
    tabId: null,
  };
  saveState();

  broadcast({ type: "SYNC_PROGRESS", message: "Fetching existing bookmarks...", synced: 0, batch: 0 });

  try {
    // Fetch existing tweet IDs so content script can skip already-synced posts
    let knownIds = [];
    try {
      const idsRes = await fetch(`${config.dashUrl}/api/bookmarks/ids`);
      if (idsRes.ok) knownIds = await idsRes.json();
    } catch {}

    broadcast({
      type: "SYNC_PROGRESS",
      message: knownIds.length > 0
        ? `Resuming — ${knownIds.length} already synced`
        : "Starting fresh sync...",
      synced: 0, batch: 0,
    });

    // Open or reuse the X bookmarks tab
    const tabs = await chrome.tabs.query({
      url: ["https://x.com/i/bookmarks*", "https://twitter.com/i/bookmarks*"],
    });
    let tab;
    if (tabs.length > 0) {
      tab = tabs[0];
      await chrome.tabs.reload(tab.id);
    } else {
      tab = await chrome.tabs.create({ url: "https://x.com/i/bookmarks", active: true });
    }
    syncState.tabId = tab.id;
    saveState();

    await waitForTabLoad(tab.id);
    await sleep(2500);

    await chrome.scripting.executeScript({
      target: { tabId: tab.id },
      func: (cfg) => window.postMessage({ type: "XBOOK_START", config: cfg }, "*"),
      args: [{ ...config, knownIds }],
    });
  } catch (err) {
    broadcast({ type: "SYNC_ERROR", error: err.message });
    syncState.syncing = false;
    saveState();
  }
}

async function startCount() {
  countState = { counting: true, tabId: null };
  broadcast({ type: "COUNT_PROGRESS", count: 0 });

  try {
    const tabs = await chrome.tabs.query({
      url: ["https://x.com/i/bookmarks*", "https://twitter.com/i/bookmarks*"],
    });
    let tab;
    if (tabs.length > 0) {
      tab = tabs[0];
      await chrome.tabs.reload(tab.id);
    } else {
      tab = await chrome.tabs.create({ url: "https://x.com/i/bookmarks", active: true });
    }
    countState.tabId = tab.id;

    await waitForTabLoad(tab.id);
    await sleep(2500);

    await chrome.scripting.executeScript({
      target: { tabId: tab.id },
      func: () => window.postMessage({ type: "XBOOK_COUNT" }, "*"),
    });
  } catch (err) {
    broadcast({ type: "COUNT_DONE", count: 0, stopped: true });
    countState.counting = false;
  }
}

async function handleBatch(posts, done, total) {
  if (!syncState.config) {
    broadcast({ type: "SYNC_ERROR", error: "Session lost — please restart sync." });
    return;
  }

  if (syncState.stop) {
    broadcast({ type: "SYNC_ERROR", error: "Stopped by user" });
    syncState.syncing = false;
    saveState();
    return;
  }

  syncState.batch++;
  syncState.total = total;

  if (posts.length > 0) {
    try {
      const res = await fetch(`${syncState.config.dashUrl}/api/bookmarks`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(posts),
      });
      const data = await res.json();
      if (!res.ok) {
        // Surface the actual server error (e.g. stale Prisma client, DB locked)
        throw new Error(data.error || `Dashboard returned ${res.status}`);
      }
      syncState.synced += data.saved;
    } catch (err) {
      broadcast({ type: "SYNC_ERROR", error: `Failed to save batch: ${err.message}` });
      syncState.syncing = false;
      saveState();
      return;
    }
  }

  saveState();

  const progress = total ? Math.round((syncState.synced / total) * 100) : undefined;

  broadcast({
    type: "SYNC_PROGRESS",
    message: done ? "Finalizing..." : `Batch ${syncState.batch} — ${syncState.synced} saved`,
    synced: syncState.synced,
    batch: syncState.batch,
    total: syncState.total,
    progress,
  });

  if (done) {
    syncState.syncing = false;
    saveState();
    broadcast({ type: "SYNC_DONE", synced: syncState.synced, total: syncState.total });
    if (syncState.tabId) {
      try { await chrome.tabs.remove(syncState.tabId); } catch {}
    }
  }
}

function broadcast(msg) {
  chrome.runtime.sendMessage(msg).catch(() => {});
}

function waitForTabLoad(tabId) {
  return new Promise((resolve) => {
    function listener(id, changeInfo) {
      if (id === tabId && changeInfo.status === "complete") {
        chrome.tabs.onUpdated.removeListener(listener);
        resolve();
      }
    }
    chrome.tabs.onUpdated.addListener(listener);
  });
}

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}
