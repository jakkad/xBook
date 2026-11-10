const DEFAULT_URL = "http://localhost:3000";
const BOOKMARKS_URL = "https://x.com/i/bookmarks";
const SOURCE_ORIGINS = new Set(["https://x.com", "https://twitter.com"]);
const PERIODIC = "xbook-periodic";
const RETRY = "xbook-retry";
const WATCHDOG = "xbook-watchdog";
const STALE_MS = 120_000;
const IDLE_MS = 75_000;
let operations = Promise.resolve();

function enqueue(task) {
  const result = operations.then(task);
  operations = result.catch(console.error);
  return result;
}

async function settings() {
  const saved = await chrome.storage.local.get(["dashUrl", "autoSync", "lastSuccess", "lastAttempt"]);
  let dashUrl = saved.dashUrl || DEFAULT_URL;
  try { dashUrl = dashboardUrl(dashUrl); } catch {}
  return { ...saved, dashUrl, autoSync: saved.autoSync !== false };
}

function dashboardUrl(value) {
  let url;
  try { url = new URL(value.trim()); } catch {}
  if (!url) throw new Error("Enter a local dashboard URL such as http://localhost:3000.");
  if (url.protocol !== "http:" || !["localhost", "127.0.0.1"].includes(url.hostname)
    || url.username || url.password || url.pathname !== "/" || url.search || url.hash) {
    throw new Error("Enter a local dashboard URL such as http://localhost:3000.");
  }
  return url.origin;
}

async function dashboardRequest(url, options, includeKnown = false) {
  let response;
  try {
    response = await fetch(`${url}/api/bookmarks/sync${includeKnown ? "?known=1" : ""}`, {
      cache: "no-store",
      redirect: "error",
      signal: AbortSignal.timeout(20_000),
      ...options,
    });
  } catch {
    throw new Error("Could not reach the dashboard. Make sure it is running and try again.");
  }
  const data = await response.json().catch(() => null);
  if (!response.ok || !data) {
    throw new Error(data?.error || "The dashboard sync endpoint is unavailable. Update the dashboard and try again.");
  }
  return data;
}

async function status() {
  const { job } = await chrome.storage.session.get("job");
  const { lastAttempt } = await settings();
  return job ?? lastAttempt ?? { phase: "idle" };
}

async function updateJob(job, patch) {
  Object.assign(job, patch, { touchedAt: Date.now() });
  await chrome.storage.session.set({ job });
}

async function finish(job, phase, patch = {}) {
  const result = { phase, dashUrl: job.dashUrl, found: job.found, at: Date.now(), ...patch };
  const record = { lastAttempt: result };
  if (phase === "done") record.lastSuccess = result;
  await chrome.storage.local.set(record);
  await chrome.storage.session.remove(["job", "knownIds"]);
  await chrome.alarms.clear(WATCHDOG);
  if (job.tabId !== undefined) await chrome.tabs.remove(job.tabId).catch(() => {});
  if (phase === "done" && result.pending > 0 && (await settings()).autoSync) {
    await scheduleRetry();
  }
  return result;
}

async function scheduleRetry() {
  if (!await chrome.alarms.get(RETRY)) await chrome.alarms.create(RETRY, { delayInMinutes: 0.5 });
}

async function start(trigger, mode = "sync") {
  const { job: current } = await chrome.storage.session.get("job");
  if (current) {
    if (Date.now() - current.touchedAt < IDLE_MS) {
      // A change during a scan may fall outside the snapshot already in flight.
      if (trigger === "change" || trigger === "retry") await scheduleRetry();
      return current;
    }
    await finish(current, "error", { error: "The previous scan stopped responding. Starting a fresh scan." });
  }

  const config = await settings();
  if (trigger !== "manual") {
    if (!config.autoSync || config.lastSuccess?.dashUrl !== config.dashUrl) return status();
    if (trigger === "popup" && Date.now() - (config.lastAttempt?.at ?? 0) < STALE_MS) return status();
  }

  const job = { runId: crypto.randomUUID(), mode, phase: "connecting", dashUrl: config.dashUrl, found: 0 };
  await updateJob(job, {});
  await chrome.alarms.create(WATCHDOG, { periodInMinutes: 1 });
  try {
    if (mode === "sync") {
      job.dashUrl = dashboardUrl(job.dashUrl);
      const state = await dashboardRequest(job.dashUrl, undefined, true);
      if (!Number.isInteger(state.revision) || !Array.isArray(state.knownIds)) {
        throw new Error("Update the dashboard to enable bookmark reconciliation.");
      }
      job.revision = state.revision;
      await chrome.storage.session.set({ knownIds: state.knownIds });
    }
    const tab = await chrome.tabs.create({ url: "about:blank", active: trigger === "manual" });
    await updateJob(job, { tabId: tab.id, phase: "scanning" });
    await chrome.tabs.update(tab.id, { url: BOOKMARKS_URL });
    return job;
  } catch (error) {
    return finish(job, "error", { error: error.message });
  }
}

function sourceUrl(sender) {
  try {
    const url = new URL(sender.url);
    if (sender.frameId === 0 && SOURCE_ORIGINS.has(url.origin)) return url;
  } catch {}
}

async function handle(message, sender) {
  const url = sourceUrl(sender);
  if (sender.url === chrome.runtime.getURL("popup.html")) {
    switch (message.type) {
      case "OPEN_POPUP": {
        // Return the current status immediately, then perform any due check.
        const current = await status();
        enqueue(() => start("popup"));
        return { status: current, settings: await settings() };
      }
      case "START_SYNC":
        return { status: await start("manual") };
      case "COUNT_BOOKMARKS":
        return { status: await start("manual", "count") };
      case "STOP_SYNC": {
        const { job } = await chrome.storage.session.get("job");
        return { status: job ? await finish(job, "stopped") : await status() };
      }
      case "SAVE_SETTINGS": {
        const dashUrl = dashboardUrl(message.dashUrl);
        const autoSync = message.autoSync !== false;
        await chrome.storage.local.set({ dashUrl, autoSync });
        if (!autoSync) await chrome.alarms.clear(RETRY);
        return { dashUrl, autoSync };
      }
    }
  }

  if (!url) return {};
  if (message.type === "X_BOOKMARK_CHANGED") {
    const config = await settings();
    if (config.autoSync && config.lastSuccess?.account === message.account && message.account
      && config.lastSuccess.dashUrl === config.dashUrl) await scheduleRetry();
    return {};
  }

  const { job } = await chrome.storage.session.get("job");
  if (!job || job.tabId !== sender.tab.id || !/^\/i\/(bookmarks|history)\/?$/.test(url.pathname)) return {};
  if (message.type === "SCAN_READY") {
    await updateJob(job, { documentId: sender.documentId, found: 0 });
    const { knownIds } = await chrome.storage.session.get("knownIds");
    return { runId: job.runId, mode: job.mode, knownIds };
  }
  if (job.runId !== message.runId || job.documentId !== sender.documentId) return {};
  if (message.type === "SCAN_PROGRESS") {
    if (Number.isSafeInteger(message.found)) await updateJob(job, { found: message.found });
  } else if (message.type === "SCAN_UNAVAILABLE") {
    if (url.pathname.startsWith("/i/bookmarks") && !job.triedHistory) {
      try {
        await updateJob(job, { triedHistory: true, documentId: null });
        await chrome.tabs.update(job.tabId, { url: "https://x.com/i/history" });
      } catch (error) {
        await finish(job, "error", { error: error.message });
      }
    } else {
      await finish(job, "error", { error: "X did not load the bookmark feed. Sign in to X and try again." });
    }
  } else if (message.type === "SCAN_ERROR") {
    await finish(job, "error", { error: String(message.error).slice(0, 220) });
  } else if (message.type === "SCAN_COMPLETE") {
    if (job.mode === "count") {
      if (Number.isSafeInteger(message.found) && message.found >= 0) {
        await finish(job, "counted", { found: message.found });
      }
      return {};
    }
    if (!Array.isArray(message.posts)) return {};
    await updateJob(job, { phase: "saving", found: message.posts.length });
    try {
      const data = await dashboardRequest(job.dashUrl, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          scanId: job.runId,
          revision: job.revision,
          account: message.account,
          posts: message.posts,
        }),
      });
      await finish(job, "done", data);
    } catch (error) {
      await finish(job, "error", { error: error.message });
    }
  }
  return {};
}

chrome.runtime.onMessage.addListener((message, sender, respond) => {
  enqueue(() => handle(message, sender)).then(respond, (error) => respond({ error: error.message }));
  return true;
});

chrome.tabs.onRemoved.addListener((id) => enqueue(async () => {
  const { job } = await chrome.storage.session.get("job");
  if (job?.tabId === id) await finish(job, "error", { error: "The X tab was closed before the scan finished." });
}));

chrome.alarms.onAlarm.addListener(({ name }) => enqueue(async () => {
  if (name === WATCHDOG) {
    const { job } = await chrome.storage.session.get("job");
    if (!job) await chrome.alarms.clear(WATCHDOG);
    else if (Date.now() - job.touchedAt >= IDLE_MS) {
      await finish(job, "error", { error: "The X scan stopped responding. Check your sign-in and try again." });
    }
  } else if (name === PERIODIC || name === RETRY) {
    await start(name === RETRY ? "retry" : "periodic");
  }
}));

async function ensurePeriodic() {
  if (!await chrome.alarms.get(PERIODIC)) await chrome.alarms.create(PERIODIC, { periodInMinutes: 30 });
}
chrome.runtime.onInstalled.addListener(() => enqueue(ensurePeriodic));
chrome.runtime.onStartup.addListener(() => enqueue(async () => {
  await ensurePeriodic();
  await start("startup");
}));
