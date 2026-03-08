// Content script — runs on x.com/i/bookmarks
(function () {
  "use strict";

  let config = null;
  let running = false;
  let seenTweetIds = new Set();   // IDs scraped this session
  let knownTweetIds = new Set();  // IDs already in dashboard (for resume)
  let allPosts = [];

  // Listen for start signal injected by background via executeScript
  window.addEventListener("message", (event) => {
    if (event.source !== window) return;
    if (event.data?.type === "XBOOK_START") {
      config = event.data.config;
      knownTweetIds = new Set(config.knownIds || []);
      if (!running) startScraping();
    }
  });

  // Listen for stop signal from background via tab message
  chrome.runtime.onMessage.addListener((msg) => {
    if (msg.type === "XBOOK_STOP") {
      running = false;
    }
  });

  async function startScraping() {
    running = true;
    seenTweetIds.clear();
    allPosts = [];

    window.scrollTo(0, 0);
    await sleep(2000); // Let the page fully render

    await scrapeLoop();
  }

  async function scrapeLoop() {
    let noNewCount = 0;
    const MAX_NO_NEW = 6;
    let consecutiveKnown = 0;
    const MAX_CONSECUTIVE_KNOWN = 10; // Stop if we see 10 already-synced posts in a row

    while (running) {
      const { newPosts, knownCount } = scrapeVisible();

      if (newPosts.length > 0) {
        noNewCount = 0;
        consecutiveKnown = 0;
        allPosts.push(...newPosts);

        // Send batch when buffer is full
        while (allPosts.length >= config.batchSize) {
          const batch = allPosts.splice(0, config.batchSize);
          await sendBatch(batch, false, seenTweetIds.size);
          // After sending, wait the configured delay before continuing scroll
          await sleep(config.delay + randomJitter(500));
        }
      } else {
        // Track consecutive known (already-synced) posts seen this scroll
        if (knownCount > 0) {
          consecutiveKnown += knownCount;
          if (consecutiveKnown >= MAX_CONSECUTIVE_KNOWN) {
            // We've scrolled into already-synced territory — stop early
            await flushAndDone();
            return;
          }
        } else {
          noNewCount++;
          if (noNewCount >= MAX_NO_NEW) {
            // No new posts found after several scrolls — reached end
            await flushAndDone();
            return;
          }
        }
      }

      // Scroll down and wait for X to render new content
      scrollDown();
      await sleep(2500 + randomJitter(1000));
    }

    // If stopped externally, flush what we have
    await flushAndDone();
  }

  async function flushAndDone() {
    running = false;
    if (allPosts.length > 0) {
      await sendBatch(allPosts, true, seenTweetIds.size);
    } else {
      await sendBatch([], true, seenTweetIds.size);
    }
  }

  function scrapeVisible() {
    const newPosts = [];
    let knownCount = 0;

    const articles = document.querySelectorAll('article[data-testid="tweet"]');

    for (const article of articles) {
      try {
        const post = extractPost(article);
        if (!post) continue;

        if (seenTweetIds.has(post.tweetId)) continue; // already processed this session
        seenTweetIds.add(post.tweetId);

        if (knownTweetIds.has(post.tweetId)) {
          // Already in dashboard — count as known, don't re-send
          knownCount++;
        } else {
          newPosts.push(post);
        }
      } catch {}
    }

    return { newPosts, knownCount };
  }

  function extractPost(article) {
    const timeEl = article.querySelector("time");
    const linkEl = timeEl?.closest("a");
    if (!linkEl) return null;

    const href = linkEl.getAttribute("href");
    if (!href) return null;

    const match = href.match(/\/([^/]+)\/status\/(\d+)/);
    if (!match) return null;

    const username = match[1];
    const tweetId = match[2];
    const postUrl = `https://x.com${href}`;
    const tweetedAt = timeEl?.getAttribute("datetime") || null;

    // Author name — find first non-@ span in the User-Name container
    const authorEl = article.querySelector('[data-testid="User-Name"]');
    let authorName = username;
    if (authorEl) {
      for (const s of authorEl.querySelectorAll("span")) {
        const text = s.textContent.trim();
        if (text && !text.startsWith("@") && text !== "·" && text.length > 0) {
          authorName = text;
          break;
        }
      }
    }

    // Profile image
    let profileImage = "";
    const imgEl = article.querySelector('img[src*="profile_images"]');
    if (imgEl) profileImage = imgEl.src;

    // Tweet text content
    const tweetTextEl = article.querySelector('[data-testid="tweetText"]');
    const content = tweetTextEl ? (tweetTextEl.innerText || tweetTextEl.textContent || "").trim() : "";

    return { tweetId, authorName, username, profileImage, content, postUrl, tweetedAt };
  }

  async function sendBatch(posts, done, total) {
    return new Promise((resolve) => {
      chrome.runtime.sendMessage({ type: "CONTENT_BATCH", posts, done, total }, resolve);
    });
  }

  function scrollDown() {
    window.scrollBy({ top: window.innerHeight * 0.8, behavior: "smooth" });
  }

  function sleep(ms) {
    return new Promise((r) => setTimeout(r, ms));
  }

  function randomJitter(max) {
    return Math.floor(Math.random() * max);
  }
})();
