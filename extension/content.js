// Isolated bridge. Only the scan tab can submit a snapshot to the worker.
(() => {
  const scanPath = /^\/i\/(bookmarks|history)\/?$/;
  const profile = () => document.querySelector('a[data-testid="AppTabBar_Profile_Link"]')
    ?.getAttribute("href")?.match(/^\/([\w]{1,15})\/?$/)?.[1]?.toLowerCase();

  let runId;
  let mode;
  let account;
  const posts = new Map();
  let reportedAt = 0;
  let knownIds;

  function send(type, data = {}) {
    return chrome.runtime.sendMessage({ type, runId, ...data });
  }

  async function finish() {
    const deadline = Date.now() + 10_000;
    while (!profile() && Date.now() < deadline) {
      await new Promise((resolve) => setTimeout(resolve, 200));
    }
    const active = profile();
    if (!active || (account && account !== active) || !scanPath.test(location.pathname)) {
      throw new Error("Could not verify the same signed-in X account throughout the scan.");
    }
    await send("SCAN_COMPLETE", mode === "count"
      ? { found: posts.size }
      : { account: active, posts: [...posts.values()] });
  }

  window.addEventListener("message", (event) => {
    if (event.source !== window || event.origin !== location.origin) return;
    const message = event.data;
    if (message?.channel !== "xbook-source") return;
    if (message.kind === "changed") {
      send("X_BOOKMARK_CHANGED", { account: profile() }).catch(() => {});
      return;
    }
    if (!runId || message.runId !== runId) return;

    if (message.kind === "page" && Array.isArray(message.posts)) {
      account ??= profile();
      for (const post of message.posts) {
        if (mode === "count" || knownIds.has(post.tweetId)) {
          posts.set(post.tweetId, { tweetId: post.tweetId });
        } else if (!posts.has(post.tweetId) || typeof post.content === "string") {
          posts.set(post.tweetId, post);
        }
      }
      if (Date.now() - reportedAt >= 500) {
        reportedAt = Date.now();
        send("SCAN_PROGRESS", { found: posts.size }).catch(() => {});
      }
    } else if (message.kind === "complete") {
      finish().catch((error) => send("SCAN_ERROR", { error: error.message }).catch(() => {}));
    } else if (message.kind === "unavailable") {
      send("SCAN_UNAVAILABLE").catch(() => {});
    } else if (message.kind === "error") {
      send("SCAN_ERROR", { error: message.error }).catch(() => {});
    }
  });

  if (scanPath.test(location.pathname)) {
    send("SCAN_READY").then((response) => {
      if (!response?.runId) return;
      runId = response.runId;
      mode = response.mode;
      knownIds = new Set(response.knownIds);
      account = profile();
      window.postMessage({ channel: "xbook-scan", kind: "start", runId }, location.origin);
    }).catch(() => {});
  }
})();
