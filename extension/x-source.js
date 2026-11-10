// Observe X's own requests. Request headers stay in this page and are used
// only to read more pages from the exact same bookmark endpoint.
(() => {
  const originalFetch = window.fetch;
  const open = XMLHttpRequest.prototype.open;
  const send = XMLHttpRequest.prototype.send;
  const setHeader = XMLHttpRequest.prototype.setRequestHeader;
  const requests = new WeakMap();
  let firstPage;
  let scan;

  function identify(rawUrl, method) {
    try {
      const url = new URL(rawUrl, location.origin);
      if (url.origin !== location.origin) return;
      const operation = url.pathname.match(/^\/i\/api\/graphql\/[^/]+\/([^/]+)$/)?.[1];
      if (method === "POST" && /^(CreateBookmark|DeleteBookmark|DeleteAllBookmarks)$/.test(operation)) {
        return { mutation: true };
      }
      const history = /^(History|HistoryTimeline)$/.test(operation);
      if (method !== "GET" || (!history && !/^(Bookmarks?|BookmarkTimeline|BookmarksTimeline)$/.test(operation))) return;
      if (!/^\/i\/(bookmarks|history)\/?$/.test(location.pathname)) return;
      const variables = JSON.parse(url.searchParams.get("variables") || "{}");
      if (!variables.cursor && !variables.bookmark_collection_id && !variables.folder_id) {
        return { url, variables, history };
      }
    } catch {
      // Unrelated or unrecognized X request.
    }
  }

  function emit(kind, data = {}) {
    window.postMessage({ channel: "xbook-source", kind, ...data }, location.origin);
  }

  function capture(request, status, body) {
    if (request.mutation) {
      if (status >= 200 && status < 300 && body?.data && !body.errors?.length) emit("changed");
      return;
    }
    if (request.history && !bookmarkTimeline(body)) return;
    if (!firstPage || (status >= 200 && status < 300 && !body?.errors?.length)) {
      firstPage = { ...request, status, body };
    }
  }

  window.fetch = function (input, init) {
    const result = originalFetch.apply(this, arguments);
    const request = identify(input instanceof Request ? input.url : String(input),
      (init?.method ?? (input instanceof Request ? input.method : "GET")).toUpperCase());
    if (request) {
      request.headers = new Headers(init?.headers ?? (input instanceof Request ? input.headers : undefined));
      result.then(async (response) => {
        capture(request, response.status, await response.clone().json().catch(() => null));
      }).catch(() => {});
    }
    return result;
  };

  XMLHttpRequest.prototype.open = function (method, url) {
    const result = open.apply(this, arguments);
    requests.delete(this);
    const request = identify(url, String(method).toUpperCase());
    if (request) requests.set(this, { ...request, headers: new Headers() });
    return result;
  };

  XMLHttpRequest.prototype.setRequestHeader = function (name, value) {
    const result = setHeader.apply(this, arguments);
    requests.get(this)?.headers.append(name, value);
    return result;
  };

  XMLHttpRequest.prototype.send = function () {
    const request = requests.get(this);
    if (request) {
      this.addEventListener("load", () => {
        let body;
        try {
          body = this.responseType === "json" ? this.response : JSON.parse(this.responseText);
        } catch {}
        capture(request, this.status, body);
      }, { once: true });
    }
    return send.apply(this, arguments);
  };

  function bookmarkTimeline(body) {
    const data = body?.data;
    const root = data?.bookmark_timeline_v2 ?? data?.bookmark_timeline;
    return root?.timeline ?? root;
  }

  function readPage(status, body) {
    if (status === 429) throw new Error("X is rate limiting requests. Try again later.");
    if (status === 401 || status === 403) throw new Error("X denied the bookmark request. Check your sign-in and try again.");
    if (status < 200 || status >= 300 || body?.errors?.length) {
      throw new Error("X returned an error while loading bookmarks.");
    }
    const instructions = bookmarkTimeline(body)?.instructions;
    if (!Array.isArray(instructions)) {
      throw new Error("X returned an unrecognized bookmark timeline.");
    }

    const posts = [];
    let next = null;
    let terminated = false;
    let recognized = instructions.length === 0;

    function readItem(item, entryId) {
      const raw = item?.tweet_results?.result;
      const tweet = raw?.tweet ?? raw;
      const id = String(tweet?.rest_id ?? entryId?.match(/^tweet-(\d+)$/)?.[1] ?? "");
      if (!/^\d{1,24}$/.test(id)) throw new Error("X returned a bookmark without an identifiable post.");
      const legacy = tweet?.legacy;
      if (!legacy) return { tweetId: id };
      const user = tweet.core?.user_results?.result;
      const username = user?.core?.screen_name ?? user?.legacy?.screen_name ?? "";
      const date = new Date(legacy.created_at);
      const note = tweet.note_tweet?.note_tweet_results?.result;
      const links = note?.entity_set?.urls ?? legacy.entities?.urls ?? [];
      let content = note?.text ?? legacy.full_text ?? "";
      for (const { url, expanded_url: expanded } of links) {
        if (url && expanded) content = content.replaceAll(url, expanded);
      }

      return {
        tweetId: id,
        username,
        authorName: user?.core?.name ?? user?.legacy?.name ?? username,
        profileImage: user?.avatar?.image_url ?? user?.legacy?.profile_image_url_https ?? "",
        content: content.replaceAll("&amp;", "&").replaceAll("&lt;", "<").replaceAll("&gt;", ">"),
        mediaUrls: [...new Set((legacy.extended_entities?.media ?? legacy.entities?.media ?? [])
          .map((media) => media.media_url_https).filter(Boolean))],
        postUrl: `https://x.com/${username || "i/web"}/status/${id}`,
        tweetedAt: Number.isNaN(date.getTime()) ? null : date.toISOString(),
      };
    }

    function readEntry(entry) {
      const content = entry.content;
      if (!content) throw new Error("X returned an incomplete bookmark entry.");
      if (content.cursorType) {
        if (content.cursorType === "Bottom") {
          if (typeof content.value !== "string") throw new Error("X returned an invalid bookmark cursor.");
          next = content.value || null;
        }
        return;
      }
      if (Array.isArray(content.items)) {
        for (const item of content.items) posts.push(readItem(item.item?.itemContent, item.entryId));
        return;
      }
      posts.push(readItem(content.itemContent, entry.entryId));
    }

    for (const instruction of instructions) {
      const type = instruction.type;
      if (type === "TimelineAddEntries" && Array.isArray(instruction.entries)) {
        recognized = true;
        instruction.entries.forEach(readEntry);
      } else if (type === "TimelineReplaceEntry" && instruction.entry) {
        recognized = true;
        readEntry(instruction.entry);
      } else if (type === "TimelineTerminateTimeline") {
        recognized = true;
        terminated ||= instruction.direction === "Bottom";
      } else if (type !== "TimelineClearCache") {
        throw new Error("X returned an unsupported bookmark timeline instruction.");
      }
    }

    if (!recognized) throw new Error("X returned an incomplete bookmark timeline.");
    return { posts, next: terminated ? null : next };
  }

  const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

  async function collect(runId, signal) {
    const deadline = Date.now() + 30_000;
    while (!firstPage && Date.now() < deadline && !signal.aborted) await pause(250);
    if (signal.aborted) return;
    if (!firstPage) {
      emit("unavailable", { runId });
      return;
    }

    const request = firstPage;
    const cursors = new Set();
    let page = readPage(request.status, request.body);
    // Release the native response once the scan has parsed it.
    firstPage = null;
    while (!signal.aborted) {
      emit("page", { runId, posts: page.posts });
      if (!page.next || (page.posts.length === 0 && cursors.has(page.next))) {
        emit("complete", { runId });
        return;
      }
      if (cursors.has(page.next)) throw new Error("X repeated a bookmark cursor. Try again.");
      cursors.add(page.next);

      await pause(1500);
      if (signal.aborted) return;
      if (!/^\/i\/(bookmarks|history)\/?$/.test(location.pathname)) {
        throw new Error("The X bookmarks tab navigated away during sync.");
      }
      const url = new URL(request.url);
      url.searchParams.set("variables", JSON.stringify({ ...request.variables, cursor: page.next }));
      const response = await originalFetch.call(window, url.href, {
        credentials: "same-origin",
        redirect: "error",
        headers: request.headers,
        cache: "no-store",
        signal: AbortSignal.any([signal, AbortSignal.timeout(15_000)]),
      });
      page = readPage(response.status, await response.json().catch(() => null));
    }
  }

  window.addEventListener("message", (event) => {
    const message = event.data;
    if (event.source !== window || event.origin !== location.origin || message?.channel !== "xbook-scan") return;
    if (message.kind === "start" && !scan) {
      scan = new AbortController();
      collect(message.runId, scan.signal).catch((error) => {
        if (!scan.signal.aborted) emit("error", { runId: message.runId, error: error.message });
      });
    } else if (message.kind === "stop") {
      scan?.abort();
    }
  });
})();
