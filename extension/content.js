// Content script — runs on x.com/i/bookmarks
(function () {
  "use strict";

  let config = null;
  let running = false;
  let seenTweetIds = new Set();   // IDs processed this session (dedup within run)
  let knownTweetIds = new Set();  // IDs already in dashboard (skip sending, but keep scrolling)
  let allPosts = [];

  // Count mode (scroll without saving)
  let counting = false;
  let countedIds = new Set();

  // Listen for start/count signals from background
  window.addEventListener("message", (event) => {
    if (event.source !== window) return;
    if (event.data?.type === "XBOOK_START") {
      config = event.data.config;
      knownTweetIds = new Set(config.knownIds || []);
      if (!running && !counting) startScraping();
    } else if (event.data?.type === "XBOOK_COUNT") {
      if (!running && !counting) startCounting();
    }
  });

  // Listen for stop signal from background
  chrome.runtime.onMessage.addListener((msg) => {
    if (msg.type === "XBOOK_STOP") { running = false; counting = false; }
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
    // noNewCount only increments when zero articles are newly encountered this scroll.
    // If articles are visible but all already-synced (knownTweetIds), anyNewlySeen=true
    // and noNewCount stays at 0 — lets the extension scroll past a large synced backlog
    // to reach older unsynced posts without hitting the stop threshold prematurely.
    let noNewCount = 0;
    const MAX_NO_NEW = 8;

    while (running) {
      const { newPosts, anyNewlySeen } = scrapeVisible();

      if (newPosts.length > 0) {
        noNewCount = 0;
        allPosts.push(...newPosts);

        // Flush complete batches
        while (allPosts.length >= config.batchSize) {
          const batch = allPosts.splice(0, config.batchSize);
          await sendBatch(batch, false, seenTweetIds.size);
          await sleep(config.delay + randomJitter(600));
        }
      } else if (!anyNewlySeen) {
        // No articles newly encountered at all — true end of page or scroll is stuck
        noNewCount++;
        if (noNewCount >= MAX_NO_NEW) {
          await flushAndDone();
          return;
        }
      }
      // else: articles seen but all already-synced → keep scrolling silently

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
    let anyNewlySeen = false;
    const articles = document.querySelectorAll('article[data-testid="tweet"]');

    for (const article of articles) {
      try {
        const post = extractPost(article);
        if (!post) continue;
        if (seenTweetIds.has(post.tweetId)) continue;
        seenTweetIds.add(post.tweetId);
        anyNewlySeen = true;
        // Skip known posts (already in dashboard) but still mark as seen
        // so we don't count them again. Keep scrolling — there may be new ones below.
        if (!knownTweetIds.has(post.tweetId)) {
          newPosts.push(post);
        }
      } catch {}
    }

    return { newPosts, anyNewlySeen };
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

    // Capture media: tweet photos and video poster frames
    const mediaUrls = [];
    const photoImgs = article.querySelectorAll(
      '[data-testid="tweetPhoto"] img, [data-testid="card.layoutSmall.media"] img, [data-testid="card.layoutLarge.media"] img'
    );
    for (const img of photoImgs) {
      if (img.src && !img.src.includes("profile_images")) {
        mediaUrls.push(img.src);
      }
    }
    const videoEl = article.querySelector("video[poster]");
    if (videoEl?.poster) mediaUrls.push(videoEl.poster);

    return { tweetId, authorName, username, profileImage, content, mediaUrls, postUrl, tweetedAt };
  }

  // ------------------------------------------------------------------
  // Count mode — scroll through all bookmarks and count without saving
  // ------------------------------------------------------------------

  async function startCounting() {
    counting = true;
    countedIds.clear();

    const col = getScrollContainer();
    if (col) col.scrollTop = 0; else window.scrollTo(0, 0);
    await sleep(2500);

    await countLoop();
  }

  async function countLoop() {
    let noNewCount = 0;
    const MAX_NO_NEW = 8;

    while (counting) {
      const { anyNewlySeen } = countVisible();

      if (anyNewlySeen) {
        noNewCount = 0;
        chrome.runtime.sendMessage({ type: "COUNT_UPDATE", count: countedIds.size });
      } else {
        noNewCount++;
        if (noNewCount >= MAX_NO_NEW) {
          counting = false;
          chrome.runtime.sendMessage({ type: "COUNT_DONE", count: countedIds.size });
          return;
        }
      }

      doScroll();
      await sleep(2500 + randomJitter(800));
    }

    // Externally stopped
    chrome.runtime.sendMessage({ type: "COUNT_DONE", count: countedIds.size, stopped: true });
  }

  function countVisible() {
    let anyNewlySeen = false;
    const articles = document.querySelectorAll('article[data-testid="tweet"]');

    for (const article of articles) {
      try {
        const timeEl = article.querySelector("time");
        const linkEl = timeEl?.closest("a");
        if (!linkEl) continue;
        const href = linkEl.getAttribute("href");
        if (!href) continue;
        const match = href.match(/\/([^/]+)\/status\/(\d+)/);
        if (!match) continue;
        const tweetId = match[2];
        if (countedIds.has(tweetId)) continue;
        countedIds.add(tweetId);
        anyNewlySeen = true;
      } catch {}
    }

    return { anyNewlySeen };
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
