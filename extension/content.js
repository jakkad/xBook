// Content script — runs on x.com/i/bookmarks
// Scrapes bookmark posts and sends batches to the background worker

(function () {
  "use strict";

  let config = null;
  let running = false;
  let seenTweetIds = new Set();
  let allPosts = [];
  let noNewCount = 0;
  const MAX_NO_NEW = 5; // Stop after 5 scrolls with no new posts

  // Listen for start signal from background (injected via executeScript)
  window.addEventListener("message", (event) => {
    if (event.source !== window) return;
    if (event.data?.type === "XBOOK_START") {
      config = event.data.config;
      if (!running) startScraping();
    }
  });

  async function startScraping() {
    running = true;
    noNewCount = 0;
    seenTweetIds.clear();
    allPosts = [];

    // Scroll to top first
    window.scrollTo(0, 0);
    await sleep(1500);

    await scrapeLoop();
  }

  async function scrapeLoop() {
    while (running) {
      const newPosts = scrapeVisible();

      if (newPosts.length === 0) {
        noNewCount++;
        if (noNewCount >= MAX_NO_NEW) {
          // Reached the end
          await sendBatch(allPosts.slice(-config.batchSize), true, allPosts.length);
          running = false;
          break;
        }
      } else {
        noNewCount = 0;
        allPosts.push(...newPosts);

        // Send batch when we have enough
        if (allPosts.length >= config.batchSize) {
          const batch = allPosts.splice(0, config.batchSize);
          await sendBatch(batch, false, null);
          await sleep(config.delay + randomJitter(500));
        }
      }

      // Scroll down
      scrollDown();
      await sleep(1800 + randomJitter(700));

      // Check if we're at the bottom
      const atBottom = isAtBottom();
      if (atBottom) {
        noNewCount++;
        if (noNewCount >= MAX_NO_NEW) {
          // Send remaining posts
          if (allPosts.length > 0) {
            await sendBatch(allPosts, true, seenTweetIds.size);
          } else {
            // Signal done with empty batch
            await sendBatch([], true, seenTweetIds.size);
          }
          running = false;
          break;
        }
        await sleep(2000);
      }
    }
  }

  function scrapeVisible() {
    const newPosts = [];

    // X renders tweets in article elements
    const articles = document.querySelectorAll('article[data-testid="tweet"]');

    for (const article of articles) {
      try {
        const post = extractPost(article);
        if (post && !seenTweetIds.has(post.tweetId)) {
          seenTweetIds.add(post.tweetId);
          newPosts.push(post);
        }
      } catch {}
    }

    return newPosts;
  }

  function extractPost(article) {
    // Tweet URL & ID
    const timeEl = article.querySelector("time");
    const linkEl = timeEl?.closest("a");
    if (!linkEl) return null;

    const href = linkEl.getAttribute("href");
    if (!href) return null;

    // href format: /username/status/TWEET_ID
    const match = href.match(/\/([^/]+)\/status\/(\d+)/);
    if (!match) return null;

    const username = match[1];
    const tweetId = match[2];
    const postUrl = `https://x.com${href}`;
    const tweetedAt = timeEl?.getAttribute("datetime") || null;

    // Author name
    const authorEl = article.querySelector('[data-testid="User-Name"]');
    let authorName = username;
    if (authorEl) {
      const spans = authorEl.querySelectorAll("span");
      for (const s of spans) {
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

    // Tweet content
    const tweetTextEl = article.querySelector('[data-testid="tweetText"]');
    let content = "";
    if (tweetTextEl) {
      content = tweetTextEl.innerText || tweetTextEl.textContent || "";
    }

    return {
      tweetId,
      authorName,
      username,
      profileImage,
      content: content.trim(),
      postUrl,
      tweetedAt,
    };
  }

  async function sendBatch(posts, done, total) {
    return new Promise((resolve) => {
      chrome.runtime.sendMessage(
        { type: "CONTENT_BATCH", posts, done, total },
        resolve
      );
    });
  }

  function scrollDown() {
    window.scrollBy({ top: window.innerHeight * 0.85, behavior: "smooth" });
  }

  function isAtBottom() {
    return (
      window.innerHeight + window.scrollY >= document.body.scrollHeight - 200
    );
  }

  function sleep(ms) {
    return new Promise((r) => setTimeout(r, ms));
  }

  function randomJitter(max) {
    return Math.floor(Math.random() * max);
  }
})();
