const STORES = ["posts", "categories", "tags", "hidden", "meta"];
const ACCOUNT = /^[a-z0-9_]{1,15}$/;
const TWEET_ID = /^\d{1,24}$/;
const DEFAULT_COLOR = "#8175e7";
let connection;

function request(operation) {
  return new Promise((resolve, reject) => {
    operation.onsuccess = () => resolve(operation.result);
    operation.onerror = () => reject(operation.error);
  });
}

function database() {
  if (!connection) {
    const open = indexedDB.open("xbook-library", 1);
    open.onupgradeneeded = () => {
      const db = open.result;
      db.createObjectStore("posts", { keyPath: "tweetId" });
      db.createObjectStore("categories", { keyPath: "id" });
      db.createObjectStore("tags", { keyPath: "id" });
      db.createObjectStore("hidden");
      db.createObjectStore("meta");
    };
    connection = request(open).then((db) => {
      db.onversionchange = () => {
        db.close();
        connection = undefined;
      };
      db.onclose = () => { connection = undefined; };
      return db;
    }).catch((error) => {
      connection = undefined;
      throw error;
    });
  }
  return connection;
}

async function transaction(names, mode, action) {
  const db = await database();
  const tx = db.transaction(names, mode);
  const stores = Object.fromEntries(names.map((name) => [name, tx.objectStore(name)]));
  const completion = new Promise((resolve, reject) => {
    tx.oncomplete = resolve;
    tx.onabort = () => reject(tx.error ?? new Error("The library update was cancelled."));
  });
  try {
    const result = await action(stores);
    await completion;
    return result;
  } catch (error) {
    try { tx.abort(); } catch {}
    await completion.catch(() => {});
    throw error;
  }
}

async function syncState(meta) {
  return (await request(meta.get("sync"))) ?? { account: null, revision: 0, pendingMissing: [] };
}

function postId(value) {
  return typeof value === "string" && TWEET_ID.test(value);
}

function fullPost(post) {
  return post && postId(post.tweetId)
    && typeof post.username === "string" && (!post.username || ACCOUNT.test(post.username.toLowerCase()))
    && typeof post.authorName === "string" && typeof post.profileImage === "string"
    && typeof post.content === "string" && Array.isArray(post.mediaUrls)
    && post.mediaUrls.every((url) => typeof url === "string")
    && (post.tweetedAt === null || (typeof post.tweetedAt === "string" && Number.isFinite(Date.parse(post.tweetedAt))));
}

function bookmark(post, createdAt, categoryIds = [], tagIds = []) {
  return {
    tweetId: post.tweetId,
    username: post.username,
    authorName: post.authorName,
    profileImage: post.profileImage,
    content: post.content,
    mediaUrls: post.mediaUrls,
    postUrl: `https://x.com/${post.username || "i/web"}/status/${post.tweetId}`,
    tweetedAt: post.tweetedAt,
    createdAt,
    categoryIds,
    tagIds,
  };
}

export function getScanState() {
  return transaction(["posts", "hidden", "meta"], "readonly", async ({ posts, hidden, meta }) => {
    const [state, ids, hiddenIds] = await Promise.all([
      syncState(meta), request(posts.getAllKeys()), request(hidden.getAllKeys()),
    ]);
    return { revision: state.revision, knownIds: ids.concat(hiddenIds) };
  });
}

export function applySnapshot({ scanId, revision, account, posts: snapshot }) {
  if (typeof account !== "string" || !ACCOUNT.test(account)
    || !Array.isArray(snapshot) || !snapshot.every((post) => post && postId(post.tweetId)
      && (Object.keys(post).length === 1 || (fullPost(post)
        && post.postUrl === `https://x.com/${post.username || "i/web"}/status/${post.tweetId}`)))) {
    throw new Error("X returned an invalid bookmark snapshot.");
  }
  const seen = new Set(snapshot.map(({ tweetId }) => tweetId));
  if (seen.size !== snapshot.length) throw new Error("X returned duplicate bookmark IDs.");

  return transaction(["posts", "hidden", "meta"], "readwrite", async ({ posts, hidden, meta }) => {
    const state = await syncState(meta);
    if (state.account && state.account !== account) {
      throw new Error(`This library is linked to @${state.account}. Switch to that account on X and try again.`);
    }
    if (state.lastScanId === scanId) return state.result;
    if (state.revision !== revision) throw new Error("The library changed during the scan. Run sync again.");

    const [existing, hiddenIds] = await Promise.all([request(posts.getAllKeys()), request(hidden.getAllKeys())]);
    const known = new Set(existing.concat(hiddenIds));
    const added = snapshot.filter((post) => Object.hasOwn(post, "content") && !known.has(post.tweetId));
    const missing = existing.filter((id) => !seen.has(id));
    const previous = new Set(state.pendingMissing);
    const confirm = state.account === null || (missing.length > 0 && missing.length === existing.length)
      || (missing.length >= 10 && missing.length * 2 >= existing.length);
    const removed = confirm ? missing.filter((id) => previous.has(id)) : missing;
    const pendingMissing = confirm ? missing.filter((id) => !previous.has(id)) : [];
    const now = Date.now();
    // X sends the newest saved entries first. Preserve that order within each scan.
    added.forEach((post, index) => posts.add(bookmark(post, new Date(now - index).toISOString())));
    removed.forEach((id) => posts.delete(id));
    const result = { account, added: added.length, removed: removed.length, pending: pendingMissing.length };
    meta.put({ account, revision: revision + 1, pendingMissing, lastScanId: scanId, result }, "sync");
    return result;
  });
}

export function readLibrary() {
  return transaction(["posts", "categories", "tags"], "readonly", async ({ posts, categories, tags }) => {
    const [bookmarks, collections, labels] = await Promise.all([
      request(posts.getAll()), request(categories.getAll()), request(tags.getAll()),
    ]);
    const alphabetical = (a, b) => a.name.localeCompare(b.name);
    return { posts: bookmarks, categories: collections.sort(alphabetical), tags: labels.sort(alphabetical) };
  });
}

export function hideBookmarks(ids) {
  return transaction(["posts", "hidden", "meta"], "readwrite", async ({ posts, hidden, meta }) => {
    const [state, existing] = await Promise.all([
      syncState(meta), Promise.all(ids.map((id) => request(posts.getKey(id)))),
    ]);
    const removed = existing.filter(Boolean);
    if (!removed.length) return;
    removed.forEach((id) => {
      posts.delete(id);
      hidden.put(true, id);
    });
    const removedIds = new Set(removed);
    meta.put({
      ...state,
      revision: state.revision + 1,
      pendingMissing: state.pendingMissing.filter((id) => !removedIds.has(id)),
    }, "sync");
  });
}

export function saveLabel(kind, { id = crypto.randomUUID(), name, color = DEFAULT_COLOR }) {
  name = name.trim();
  if (!name || name.length > 80) throw new Error("Enter a name between 1 and 80 characters.");
  return transaction([kind], "readwrite", async (stores) => {
    const store = stores[kind];
    const records = await request(store.getAll());
    if (records.some((record) => record.id !== id && record.name.toLowerCase() === name.toLowerCase())) {
      throw new Error("That name is already in use.");
    }
    store.put(kind === "categories" ? { id, name, color } : { id, name });
  });
}

export function deleteLabel(kind, id) {
  const field = kind === "categories" ? "categoryIds" : "tagIds";
  return transaction(["posts", kind], "readwrite", async ({ posts, [kind]: labels }) => {
    const bookmarks = await request(posts.getAll());
    for (const post of bookmarks) {
      if (post[field].includes(id)) posts.put({ ...post, [field]: post[field].filter((value) => value !== id) });
    }
    labels.delete(id);
  });
}

export function assignLabels(ids, { categoryIds, tagIds }, mode) {
  return transaction(["posts", "categories", "tags"], "readwrite", async ({ posts, categories, tags }) => {
    const [bookmarks, validCategories, validTags] = await Promise.all([
      Promise.all(ids.map((id) => request(posts.get(id)))),
      request(categories.getAllKeys()),
      request(tags.getAllKeys()),
    ]);
    const selectedCategories = categoryIds.filter((id) => validCategories.includes(id));
    const selectedTags = tagIds.filter((id) => validTags.includes(id));
    function apply(current, selected) {
      if (mode === "add") return [...new Set(current.concat(selected))];
      if (mode === "remove") return current.filter((id) => !selected.includes(id));
      return selected;
    }
    for (const post of bookmarks) {
      if (post) posts.put({
        ...post,
        categoryIds: apply(post.categoryIds, selectedCategories),
        tagIds: apply(post.tagIds, selectedTags),
      });
    }
  });
}

export function exportLibrary() {
  return transaction(STORES, "readonly", async ({ posts, categories, tags, hidden, meta }) => {
    const [bookmarks, collections, labels, hiddenIds, state] = await Promise.all([
      request(posts.getAll()), request(categories.getAll()), request(tags.getAll()),
      request(hidden.getAllKeys()), syncState(meta),
    ]);
    return { format: "xbook-library", version: 1, account: state.account,
      posts: bookmarks, categories: collections, tags: labels, hidden: hiddenIds };
  });
}

function unique(records, key) {
  return new Set(records.map(key)).size === records.length;
}

function validLabels(records, kind) {
  return Array.isArray(records) && records.every((record) => record
    && typeof record.id === "string" && record.id && typeof record.name === "string" && record.name.trim()
    && (kind === "tags" || (typeof record.color === "string" && /^#[\da-f]{6}$/i.test(record.color))))
    && unique(records, (record) => record.id);
}

export function importLibrary(backup) {
  if (backup?.format !== "xbook-library" || backup.version !== 1
    || !(backup.account === null || (typeof backup.account === "string" && ACCOUNT.test(backup.account)))
    || !validLabels(backup.categories, "categories") || !validLabels(backup.tags, "tags")
    || !Array.isArray(backup.hidden) || !backup.hidden.every(postId) || !Array.isArray(backup.posts)) {
    throw new Error("Choose a valid xBook library backup.");
  }
  const categoryIds = new Set(backup.categories.map(({ id }) => id));
  const tagIds = new Set(backup.tags.map(({ id }) => id));
  const hiddenIds = new Set(backup.hidden);
  if (!backup.posts.every((post) => fullPost(post) && !hiddenIds.has(post.tweetId)
    && typeof post.createdAt === "string" && Number.isFinite(Date.parse(post.createdAt))
    && Array.isArray(post.categoryIds) && post.categoryIds.every((id) => categoryIds.has(id))
    && Array.isArray(post.tagIds) && post.tagIds.every((id) => tagIds.has(id)))
    || !unique(backup.posts, ({ tweetId }) => tweetId)) {
    throw new Error("The backup contains invalid or duplicate bookmarks.");
  }

  return transaction(STORES, "readwrite", async ({ posts, categories, tags, hidden, meta }) => {
    const state = await syncState(meta);
    Object.values({ posts, categories, tags, hidden }).forEach((store) => store.clear());
    backup.categories.forEach(({ id, name, color }) => categories.add({ id, name, color }));
    backup.tags.forEach(({ id, name }) => tags.add({ id, name }));
    backup.hidden.forEach((id) => hidden.put(true, id));
    backup.posts.forEach((post) => posts.add(bookmark(post, post.createdAt, post.categoryIds, post.tagIds)));
    meta.put({ account: backup.account, revision: state.revision + 1, pendingMissing: [] }, "sync");
  });
}

export function getAIConnection(provider) {
  return transaction(["meta"], "readonly", ({ meta }) => request(meta.get(`ai-connection:${provider}`)));
}

export function saveAIConnection(provider, connection) {
  return transaction(["meta"], "readwrite", ({ meta }) => request(
    connection ? meta.put(connection, `ai-connection:${provider}`) : meta.delete(`ai-connection:${provider}`),
  ));
}

export function applyOrganization(assignments, scope) {
  return transaction(["posts", "categories", "tags"], "readwrite", async ({ posts, categories, tags }) => {
    const [bookmarks, allCategories, allTags] = await Promise.all([
      Promise.all(assignments.map(({ tweetId }) => request(posts.get(tweetId)))),
      request(categories.getAll()), request(tags.getAll()),
    ]);
    const byName = (labels) => new Map(labels.map(({ id, name }) => [name.toLowerCase(), id]));
    const categoryNames = byName(allCategories);
    const tagNames = byName(allTags);

    function labelId(store, labels, name, fields) {
      const key = name.toLowerCase();
      if (!labels.has(key)) {
        const id = crypto.randomUUID();
        store.add({ id, name, ...fields });
        labels.set(key, id);
      }
      return labels.get(key);
    }

    let updated = 0;
    let skipped = 0;
    assignments.forEach((assignment, index) => {
      const post = bookmarks[index];
      if (!post || (scope === "uncategorized" && post.categoryIds.length)) {
        skipped++;
        return;
      }
      const category = labelId(categories, categoryNames, assignment.category, { color: DEFAULT_COLOR });
      const suggestedTags = assignment.tags.map((tag) => labelId(tags, tagNames, tag));
      const categoryIds = [...new Set([...post.categoryIds, category])];
      const tagIds = [...new Set([...post.tagIds, ...suggestedTags])];
      if (categoryIds.length !== post.categoryIds.length || tagIds.length !== post.tagIds.length) {
        posts.put({ ...post, categoryIds, tagIds });
        updated++;
      }
    });
    return { updated, skipped };
  });
}
