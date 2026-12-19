import {
  assignLabels, deleteLabel, exportLibrary, hideBookmarks, importLibrary, readLibrary, saveLabel,
} from "./library-db.js";

const $ = (id) => document.getElementById(id);
const sortControl = $("sort");
const PAGE_SIZE = 24;
const numbers = new Intl.NumberFormat();
const date = new Intl.DateTimeFormat(undefined, { dateStyle: "medium" });
const filters = [
  { id: "all", name: "All bookmarks" },
  { id: "uncategorized", name: "Uncategorized" },
  { id: "media", name: "With media" },
];
const activePhases = new Set(["connecting", "scanning", "saving"]);
const selection = new Set();
let library = { posts: [], categories: [], tags: [] };
let view = { kind: "view", id: "all" };
let page = 1;
let visible = [];
let selectMode = false;
let layout = localStorage.getItem("xbook-layout") === "list" ? "list" : "grid";
let refreshRevision = 0;
let syncRevision = 0;

function element(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

function button(text, action, className) {
  const node = element("button", className, text);
  node.type = "button";
  node.addEventListener("click", action);
  return node;
}

async function refresh() {
  const revision = ++refreshRevision;
  try {
    const next = await readLibrary();
    if (revision !== refreshRevision) return;
    library = next;
    const ids = new Set(library.posts.map(({ tweetId }) => tweetId));
    for (const id of selection) if (!ids.has(id)) selection.delete(id);
    if (view.kind !== "view" && !library[view.kind].some(({ id }) => id === view.id)) {
      view = { kind: "view", id: "all" };
    }
    render();
  } catch (error) {
    if (revision === refreshRevision) $("notice").textContent = error.message;
  }
}

function changeView(kind, id) {
  view = { kind, id };
  selection.clear();
  page = 1;
  render();
  document.querySelector('.nav-item[aria-current="true"]')?.focus();
}

function navItem(kind, { id, name, color }, count) {
  const node = button("", () => changeView(kind, id), "nav-item");
  if (view.kind === kind && view.id === id) node.setAttribute("aria-current", "true");
  if (kind === "categories") {
    const mark = element("span", "nav-mark");
    mark.style.setProperty("--label-color", color);
    node.append(mark);
  }
  if (kind === "tags") node.append(element("span", "tag-mark", "#"));
  node.append(element("span", "nav-name", name), element("span", "nav-meta", numbers.format(count)));
  return node;
}

function renderNavigation() {
  const counts = { all: library.posts.length, uncategorized: 0, media: 0 };
  const categories = new Map();
  const tags = new Map();
  for (const post of library.posts) {
    if (!post.categoryIds.length) counts.uncategorized++;
    if (post.mediaUrls.length) counts.media++;
    for (const id of post.categoryIds) categories.set(id, (categories.get(id) ?? 0) + 1);
    for (const id of post.tagIds) tags.set(id, (tags.get(id) ?? 0) + 1);
  }
  $("views").replaceChildren(...filters.map((filter) => navItem("view", filter, counts[filter.id])));
  $("categories").replaceChildren(...library.categories.map((label) => navItem("categories", label, categories.get(label.id) ?? 0)));
  $("tags").replaceChildren(...library.tags.map((label) => navItem("tags", label, tags.get(label.id) ?? 0)));
}

function matchesView(post) {
  if (view.kind === "categories") return post.categoryIds.includes(view.id);
  if (view.kind === "tags") return post.tagIds.includes(view.id);
  if (view.id === "uncategorized") return !post.categoryIds.length;
  if (view.id === "media") return post.mediaUrls.length > 0;
  return true;
}

function photo(value, description, className) {
  let url;
  try { url = new URL(value); } catch { return null; }
  if (url.protocol !== "https:" || url.username || url.password) return null;
  const node = element("img", className);
  node.alt = description;
  node.loading = "lazy";
  node.referrerPolicy = "no-referrer";
  node.src = url.href;
  return node;
}

function sourceLink(post) {
  const link = element("a", "", "Open on X ↗");
  link.href = post.postUrl;
  link.target = "_blank";
  link.rel = "noopener noreferrer";
  return link;
}

function postDetails(post) {
  const body = openDialog(post.authorName || post.username || "Bookmark");
  const metadata = [post.username && `@${post.username}`, post.tweetedAt && date.format(new Date(post.tweetedAt))];
  body.append(element("p", "muted", metadata.filter(Boolean).join(" · ")), element("p", "post-content", post.content));
  for (const url of post.mediaUrls) {
    const image = photo(url, "Image attached to the post", "dialog-media");
    if (image) body.append(image);
  }
  const actions = element("div", "form-actions");
  actions.append(sourceLink(post));
  body.append(actions);
}

function postCard(post, categories, tags) {
  const card = element("article", "bookmark");
  const top = element("div", "post-top");
  const avatar = element("div", "avatar", (post.authorName || post.username).charAt(0).toUpperCase() || "X");
  avatar.setAttribute("aria-hidden", "true");
  const avatarImage = photo(post.profileImage, "");
  if (avatarImage) {
    avatarImage.addEventListener("error", () => avatarImage.remove(), { once: true });
    avatar.prepend(avatarImage);
  }
  const author = element("div", "author");
  author.append(element("strong", "", post.authorName || post.username || "X bookmark"));
  const metadata = [post.username && `@${post.username}`, post.tweetedAt && date.format(new Date(post.tweetedAt))];
  author.append(element("span", "", metadata.filter(Boolean).join(" · ")));
  top.append(avatar, author);
  if (selectMode) {
    const checkbox = element("input");
    checkbox.type = "checkbox";
    checkbox.checked = selection.has(post.tweetId);
    checkbox.setAttribute("aria-label", `Select bookmark from ${post.authorName || post.username || "X"}`);
    checkbox.addEventListener("change", () => {
      if (checkbox.checked) selection.add(post.tweetId);
      else selection.delete(post.tweetId);
      renderSelection();
    });
    top.append(checkbox);
  }
  card.append(top, element("p", "post-content post-preview", post.content));
  const image = photo(post.mediaUrls[0], "Image attached to the post");
  if (image) {
    const frame = element("figure", "media");
    image.addEventListener("error", () => frame.remove(), { once: true });
    frame.append(image);
    card.append(frame);
  }
  const names = [
    ...post.categoryIds.map((id) => categories.get(id)?.name).filter(Boolean),
    ...post.tagIds.map((id) => tags.get(id)?.name).filter(Boolean).map((name) => `#${name}`),
  ];
  if (names.length) {
    const chips = element("div", "label-chips");
    chips.append(...names.map((name) => element("span", "chip", name)));
    card.append(chips);
  }
  const actions = element("div", "post-actions");
  actions.append(button("Details", () => postDetails(post)), button("Labels", () => assign([post.tweetId])),
    button("Hide", () => confirmHide([post.tweetId])), sourceLink(post));
  card.append(actions);
  return card;
}

function renderSelection() {
  $("selection").hidden = !selectMode;
  $("select").setAttribute("aria-pressed", String(selectMode));
  $("select").textContent = selectMode ? "Done selecting" : "Select";
  $("selected-count").textContent = `${numbers.format(selection.size)} selected`;
  $("select-page").disabled = !visible.length;
  for (const id of ["assign-selected", "hide-selected", "clear-selected"]) {
    $(id).disabled = !selection.size;
  }
}

function render() {
  renderNavigation();
  const categoryMap = new Map(library.categories.map((label) => [label.id, label]));
  const tagMap = new Map(library.tags.map((label) => [label.id, label]));
  const query = $("search").value.trim().toLowerCase();
  const posts = library.posts.filter((post) => matchesView(post) && (!query
    || [post.content, post.username, post.authorName,
      ...post.categoryIds.map((id) => categoryMap.get(id)?.name),
      ...post.tagIds.map((id) => tagMap.get(id)?.name),
    ].some((text) => text?.toLowerCase().includes(query))));
  const sort = sortControl.value;
  posts.sort((a, b) => {
    if (sort === "posted-desc" || sort === "posted-asc") {
      const postedA = Date.parse(a.tweetedAt);
      const postedB = Date.parse(b.tweetedAt);
      const undated = Number(Number.isNaN(postedA)) - Number(Number.isNaN(postedB));
      if (undated) return undated;
      const byPosted = sort === "posted-asc" ? postedA - postedB : postedB - postedA;
      if (byPosted) return byPosted;
    }
    const bySaved = Date.parse(b.createdAt) - Date.parse(a.createdAt);
    return (sort === "saved-asc" ? -bySaved : bySaved)
      || b.tweetId.length - a.tweetId.length || b.tweetId.localeCompare(a.tweetId);
  });
  const pages = Math.max(1, Math.ceil(posts.length / PAGE_SIZE));
  page = Math.min(page, pages);
  visible = posts.slice((page - 1) * PAGE_SIZE, page * PAGE_SIZE);

  const options = view.kind === "view" ? filters : library[view.kind];
  $("view-title").textContent = options.find(({ id }) => id === view.id)?.name || "All bookmarks";
  $("view-count").textContent = `${numbers.format(posts.length)} ${posts.length === 1 ? "bookmark" : "bookmarks"}`;
  $("layout").textContent = layout === "grid" ? "List view" : "Grid view";
  $("layout").setAttribute("aria-label", layout === "grid" ? "Switch to list view" : "Switch to grid view");
  $("bookmarks").classList.toggle("list", layout === "list");
  $("bookmarks").replaceChildren(...visible.map((post) => postCard(post, categoryMap, tagMap)));
  $("empty").hidden = posts.length > 0;
  $("empty-title").textContent = query ? "No matching bookmarks" : "No bookmarks here yet";
  $("empty-description").textContent = query ? "Try a different search."
    : library.posts.length ? "Bookmarks that match this view will appear here."
      : "Sign in to X and click Sync now to fill your library.";
  $("pagination").hidden = pages < 2;
  $("previous").disabled = page === 1;
  $("next").disabled = page === pages;
  $("page-number").textContent = `Page ${numbers.format(page)} of ${numbers.format(pages)}`;
  renderSelection();
}

function openDialog(title) {
  $("dialog-title").textContent = title;
  $("dialog-error").textContent = "";
  $("dialog-body").replaceChildren();
  if (!$("dialog").open) $("dialog").showModal();
  return $("dialog-body");
}

async function commit(action, message, controls, onSuccess = () => $("dialog").close()) {
  controls.forEach((control) => { control.disabled = true; });
  $("dialog-error").textContent = "";
  try {
    await action();
    $("notice").textContent = message;
    await refresh();
    onSuccess();
  } catch (error) {
    $("dialog-error").textContent = error.message;
  } finally {
    controls.forEach((control) => { control.disabled = false; });
  }
}

function confirmHide(ids) {
  const body = openDialog(ids.length === 1 ? "Hide bookmark?" : `Hide ${ids.length} bookmarks?`);
  body.append(element("p", "muted", "Hidden bookmarks are removed from xBook and skipped on future syncs. They stay bookmarked on X."));
  const hide = button("Hide", () => commit(() => hideBookmarks(ids), "Bookmarks hidden.", [hide, cancel]), "danger");
  const cancel = button("Cancel", () => $("dialog").close());
  const actions = element("div", "form-actions");
  actions.append(cancel, hide);
  body.append(actions);
}

function field(label, input) {
  const wrapper = element("label", "field", label);
  wrapper.append(input);
  return wrapper;
}

function labelOptions(name, labels, checked) {
  const group = element("fieldset", "label-options");
  group.append(element("legend", "", name));
  if (!labels.length) group.append(element("span", "muted", `No ${name.toLowerCase()} yet`));
  for (const label of labels) {
    const option = element("label", "option");
    const input = element("input");
    input.type = "checkbox";
    input.name = name;
    input.value = label.id;
    input.checked = checked.includes(label.id);
    option.append(input, document.createTextNode(label.name));
    group.append(option);
  }
  return group;
}

function assign(ids) {
  const body = openDialog("Assign labels");
  const form = element("form");
  const post = ids.length === 1 ? library.posts.find(({ tweetId }) => tweetId === ids[0]) : null;
  const mode = element("select");
  if (!post) {
    mode.append(new Option("Add selected labels", "add"), new Option("Remove selected labels", "remove"));
    form.append(field("Action", mode));
  }
  form.append(labelOptions("Categories", library.categories, post?.categoryIds ?? []),
    labelOptions("Tags", library.tags, post?.tagIds ?? []));
  const save = element("button", "primary", "Apply labels");
  save.type = "submit";
  const actions = element("div", "form-actions");
  actions.append(save);
  form.append(actions);
  form.addEventListener("submit", (event) => {
    event.preventDefault();
    const data = new FormData(form);
    const labels = { categoryIds: data.getAll("Categories"), tagIds: data.getAll("Tags") };
    commit(() => assignLabels(ids, labels, post ? "replace" : mode.value), "Labels updated.", [save]);
  });
  body.append(form);
}

function manageLabels(kind) {
  const category = kind === "categories";
  const singular = category ? "category" : "tag";
  const body = openDialog(category ? "Manage categories" : "Manage tags");
  const create = button(`New ${singular}`, () => editLabel(kind), "primary");
  if (!library[kind].length) body.append(element("p", "muted", `No ${kind} yet.`));
  for (const label of library[kind]) {
    const row = element("div", "label-row");
    const edit = button("Edit", () => editLabel(kind, label));
    const remove = button("Delete", () => {
      const content = openDialog(`Delete ${singular}?`);
      content.append(element("p", "muted", `“${label.name}” will be removed from all bookmarks.`));
      const cancel = button("Cancel", () => manageLabels(kind));
      const confirm = button("Delete", () => commit(() => deleteLabel(kind, label.id), "Label deleted.",
        [cancel, confirm], () => manageLabels(kind)), "danger");
      const actions = element("div", "form-actions");
      actions.append(cancel, confirm);
      content.append(actions);
    }, "danger");
    edit.setAttribute("aria-label", `Edit ${label.name}`);
    remove.setAttribute("aria-label", `Delete ${label.name}`);
    row.append(element("span", "", label.name), edit, remove);
    body.append(row);
  }
  body.append(create);
}

function editLabel(kind, label) {
  const category = kind === "categories";
  const body = openDialog(`${label ? "Edit" : "New"} ${category ? "category" : "tag"}`);
  const form = element("form");
  const name = element("input");
  name.required = true;
  name.maxLength = 80;
  name.value = label?.name ?? "";
  form.append(field("Name", name));
  const color = element("input");
  if (category) {
    color.type = "color";
    color.value = label?.color ?? "#8175e7";
    form.append(field("Color", color));
  }
  const save = element("button", "primary", "Save");
  save.type = "submit";
  const actions = element("div", "form-actions");
  actions.append(button("Back", () => manageLabels(kind)), save);
  form.append(actions);
  form.addEventListener("submit", (event) => {
    event.preventDefault();
    commit(() => saveLabel(kind, { id: label?.id, name: name.value, color: category ? color.value : undefined }),
      "Label saved.", [save], () => manageLabels(kind));
  });
  body.append(form);
  name.focus();
}

function backups() {
  const body = openDialog("Library backups");
  body.append(element("p", "muted", "Download a copy of your library before switching Chrome profiles or uninstalling xBook."));
  const download = button("Download backup", async () => {
    download.disabled = true;
    $("dialog-error").textContent = "";
    try {
      const data = await exportLibrary();
      const url = URL.createObjectURL(new Blob([JSON.stringify(data, null, 2)], { type: "application/json" }));
      const link = element("a");
      link.href = url;
      link.download = `xbook-backup-${new Date().toISOString().slice(0, 10)}.json`;
      link.click();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
    } catch (error) {
      $("dialog-error").textContent = error.message;
    } finally {
      download.disabled = false;
    }
  }, "primary");
  const input = element("input");
  input.type = "file";
  input.accept = ".json,application/json";
  input.required = true;
  const form = element("form");
  form.append(element("p", "muted", "Restoring a backup replaces the library on this device."), field("Choose backup", input));
  const restore = element("button", "danger", "Restore backup");
  restore.type = "submit";
  const actions = element("div", "form-actions");
  actions.append(restore);
  form.append(actions);
  form.addEventListener("submit", (event) => {
    event.preventDefault();
    const file = input.files[0];
    if (!file || !confirm("Replace the current library with this backup?")) return;
    commit(async () => {
      let backup;
      try { backup = JSON.parse(await file.text()); }
      catch { throw new Error("Could not read the backup as JSON."); }
      await importLibrary(backup);
      await requestSync("RESET_SYNC_STATUS");
      selection.clear();
      view = { kind: "view", id: "all" };
      page = 1;
    }, "Library restored.", [restore, download]);
  });
  body.append(download, form);
}

async function requestSync(type) {
  const revision = ++syncRevision;
  if (type === "START_SYNC") $("sync").disabled = true;
  try {
    const response = await chrome.runtime.sendMessage({ type });
    if (revision !== syncRevision) return;
    if (response?.error) throw new Error(response.error);
    const { status, settings } = response;
    const busy = activePhases.has(status.phase);
    $("sync").disabled = busy;
    $("stop").hidden = !busy || status.phase === "saving";
    const copy = {
      idle: "",
      connecting: "Opening your local library…",
      scanning: `Reading X bookmarks · ${numbers.format(status.found ?? 0)} found`,
      saving: "Updating your library…",
      done: `Last sync · ${numbers.format(status.added ?? 0)} added · ${numbers.format(status.removed ?? 0)} removed`,
      counted: settings?.lastSuccess ? "Your library is ready." : "",
      stopped: "Sync stopped.",
      error: status.error || "Sync couldn’t finish. Check that you’re signed in to X and try again.",
    };
    $("sync-status").textContent = status.pending
      ? `${numbers.format(status.pending)} missing bookmarks need a second scan to confirm removal.`
      : copy[status.phase];
    $("sync-status").style.color = status.phase === "error" ? "var(--danger)" : "";
  } catch (error) {
    if (revision !== syncRevision) return;
    $("sync").disabled = false;
    $("sync-status").textContent = error.message;
  }
}

function changePage(next) {
  page = next;
  render();
  window.scrollTo(0, 0);
}

$("sync").addEventListener("click", () => requestSync("START_SYNC"));
$("stop").addEventListener("click", () => requestSync("STOP_SYNC"));
$("backup").addEventListener("click", backups);
$("close-dialog").addEventListener("click", () => $("dialog").close());
document.querySelectorAll("[data-manage]").forEach((node) => {
  node.addEventListener("click", () => manageLabels(node.dataset.manage));
});
$("search").addEventListener("input", () => { page = 1; render(); });
const savedSort = localStorage.getItem("xbook-sort");
if (Array.from(sortControl.options).some(({ value }) => value === savedSort)) {
  sortControl.value = savedSort;
}
sortControl.addEventListener("change", () => {
  localStorage.setItem("xbook-sort", sortControl.value);
  page = 1;
  render();
});
$("previous").addEventListener("click", () => changePage(page - 1));
$("next").addEventListener("click", () => changePage(page + 1));
$("select").addEventListener("click", () => {
  selectMode = !selectMode;
  selection.clear();
  render();
});
$("select-page").addEventListener("click", () => {
  visible.forEach(({ tweetId }) => selection.add(tweetId));
  render();
});
$("clear-selected").addEventListener("click", () => { selection.clear(); render(); });
$("assign-selected").addEventListener("click", () => assign([...selection]));
$("hide-selected").addEventListener("click", () => confirmHide([...selection]));
$("layout").addEventListener("click", () => {
  layout = layout === "grid" ? "list" : "grid";
  localStorage.setItem("xbook-layout", layout);
  render();
});
document.addEventListener("keydown", (event) => {
  if ($("dialog").open) return;
  const editing = event.target instanceof HTMLElement && event.target.closest("input, select, textarea, [contenteditable]");
  if ((!editing && event.key === "/") || ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "k")) {
    event.preventDefault();
    $("search").focus();
  }
});
chrome.storage.onChanged.addListener((changes, area) => {
  if ((area === "session" && changes.job) || (area === "local" && changes.lastAttempt)) requestSync("GET_STATUS");
  if (area === "local" && changes.lastSuccess) refresh();
});
window.addEventListener("focus", refresh);
refresh();
requestSync("GET_STATUS");
