// Content script — runs on x.com/i/bookmarks
(function () {
  "use strict";

  let config = null;
  let running = false;
  let seenTweetIds = new Set();   // IDs processed this session (dedup within run)
  let knownTweetIds = new Set();  // IDs already in dashboard (skip sending, but keep scrolling)
  let allPosts = [];

  // Listen for start signal from background
  window.addEventListener("message", (event) => {
    if (event.source !== window) return;
    if (event.data?.type === "XBOOK_START") {
      config = event.data.config;
      knownTweetIds = new Set(config.knownIds || []);
      if (!running) startScraping();
    }
  });

  // Listen for stop signal from background
  chrome.runtime.onMessage.addListener((msg) => {
    if (msg.type === "XBOOK_STOP") running = false;
  });

  async function startScraping() {
    running = true;
    seenTweetIds.clear();
    allPosts = [];

    // Scroll to the very top first
    const col = getScrollContainer();
    if (col) col.scrollTop = 0; else window.scrollTo(0, 0);
    await sleep(2500);

    await scrapeLoop();
  }

  async function scrapeLoop() {
    let noNewCount = 0;
    const MAX_NO_NEW = 10; // Must see no new posts for 10 consecutive scrolls before stopping

    while (running) {
      const newPosts = scrapeVisible();

      if (newPosts.length > 0) {
        noNewCount = 0;
        allPosts.push(...newPosts);

        // Flush complete batches
        while (allPosts.length >= config.batchSize) {
          const batch = allPosts.splice(0, config.batchSize);
          await sendBatch(batch, false, seenTweetIds.size);
          await sleep(config.delay + randomJitter(600));
        }
      } else {
        noNewCount++;
        if (noNewCount >= MAX_NO_NEW) {
          await flushAndDone();
          return;
        }
      }

      // Scroll the correct container and wait for X to load new content
      doScroll();
      await sleep(3000 + randomJitter(1200));
    }

    // Externally stopped — flush anything buffered
    await flushAndDone();
  }

  async function flushAndDone() {
    running = false;
    await sendBatch(allPosts.splice(0), true, seenTweetIds.size);
  }

  function scrapeVisible() {
    const newPosts = [];
    const articles = document.querySelectorAll('article[data-testid="tweet"]');

    for (const article of articles) {
      try {
        const post = extractPost(article);
        if (!post) continue;
        if (seenTweetIds.has(post.tweetId)) continue;
        seenTweetIds.add(post.tweetId);
        // Skip known posts (already in dashboard) but still mark as seen
        // so we don't count them again. Keep scrolling — there may be new ones below.
        if (!knownTweetIds.has(post.tweetId)) {
          newPosts.push(post);
        }
      } catch {}
    }

    return newPosts;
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

    const authorEl = article.querySelector('[data-testid="User-Name"]');
    let authorName = username;
    if (authorEl) {
      for (const s of authorEl.querySelectorAll("span")) {
        const text = s.textContent.trim();
        if (text && !text.startsWith("@") && text !== "·") {
          authorName = text;
          break;
        }
      }
    }

    let profileImage = "";
    const imgEl = article.querySelector('img[src*="profile_images"]');
    if (imgEl) profileImage = imgEl.src;

    const tweetTextEl = article.querySelector('[data-testid="tweetText"]');
    const content = tweetTextEl
      ? (tweetTextEl.innerText || tweetTextEl.textContent || "").trim()
      : "";

    return { tweetId, authorName, username, profileImage, content, postUrl, tweetedAt };
  }

  // ------------------------------------------------------------------
  // Scroll helpers — X renders inside a column div, NOT the window
  // ------------------------------------------------------------------

  function getScrollContainer() {
    // X's primary column is the actual scrollable element
    const selectors = [
      '[data-testid="primaryColumn"]',
      'div[aria-label="Timeline: Bookmarks"]',
      'main [data-testid="cellInnerDiv"]',
    ];
    for (const sel of selectors) {
      const el = document.querySelector(sel);
      if (el && el.scrollHeight > el.clientHeight + 100) return el;
    }
    // Walk up from a tweet article to find a scrollable ancestor
    const tweet = document.querySelector('article[data-testid="tweet"]');
    if (tweet) {
      let el = tweet.parentElement;
      while (el && el !== document.documentElement) {
        const style = getComputedStyle(el);
        if (["scroll", "auto"].includes(style.overflowY) && el.scrollHeight > el.clientHeight + 100) {
          return el;
        }
        el = el.parentElement;
      }
    }
    return null;
  }

  function doScroll() {
    const col = getScrollContainer();
    const amount = (col ? col.clientHeight : window.innerHeight) * 0.85;

    if (col) {
      col.scrollBy({ top: amount, behavior: "instant" });
      // Also dispatch a scroll event so X's virtual list triggers loading
      col.dispatchEvent(new Event("scroll", { bubbles: true }));
    }

    // Always scroll the window too as a fallback
    window.scrollBy({ top: amount, behavior: "instant" });
    window.dispatchEvent(new Event("scroll", { bubbles: true }));
    document.documentElement.scrollBy({ top: amount, behavior: "instant" });
  }

  // ------------------------------------------------------------------

  async function sendBatch(posts, done, total) {
    return new Promise((resolve) => {
      chrome.runtime.sendMessage({ type: "CONTENT_BATCH", posts, done, total }, resolve);
    });
  }

  function sleep(ms) {
    return new Promise((r) => setTimeout(r, ms));
  }

  function randomJitter(max) {
    return Math.floor(Math.random() * max);
  }
})();
