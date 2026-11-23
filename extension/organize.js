import { applyOrganization, getAIConnection, readLibrary, saveAIConnection } from "./library-db.js";
import { ORGANIZE_PROMPT, PROVIDERS, organizeData, parseAssignments, requestAssignments } from "./organize-ai.js";

const $ = (id) => document.getElementById(id);
const count = new Intl.NumberFormat();
const BATCH_SIZE = 20;
let library;
let connection;
let connectionLoading = false;
let run;
let applying = false;
let suggestions = [];

function selectedProvider() {
  return PROVIDERS[$("provider").value];
}

function currentData() {
  return organizeData(library, $("scope").value);
}

function errorMessage(error = "") {
  $("organize-error").textContent = error instanceof Error ? error.message : error;
}

function showStatus(message) {
  $("organize-status").textContent = message;
}

function controls() {
  const busy = !!run || applying;
  const total = library?.posts.filter((post) => $("scope").value === "all" || !post.categoryIds.length).length ?? 0;
  $("scope-count").textContent = library ? `${count.format(total)} ${total === 1 ? "bookmark" : "bookmarks"}` : "";
  $("scope").disabled = busy || !library;
  $("provider").disabled = busy || connectionLoading;
  $("api-key").disabled = busy || connectionLoading;
  $("model").disabled = busy || connectionLoading;
  $("save-key").disabled = busy || connectionLoading;
  $("remove-key").hidden = !connection;
  $("remove-key").disabled = busy || connectionLoading;
  $("generate").disabled = busy || connectionLoading || !connection || !total;
  $("cancel-run").hidden = !run;
  $("cancel-run").disabled = run?.signal.aborted ?? false;
  $("api-mode").disabled = busy;
  $("manual-mode").disabled = busy;
  $("export-data").disabled = busy || !total;
  $("review-response").disabled = busy || !total;
  $("apply").disabled = busy || !suggestions.length;
  $("discard").disabled = busy;
}

async function loadLibrary() {
  library = await readLibrary();
  controls();
}

async function loadConnection() {
  const id = $("provider").value;
  const provider = selectedProvider();
  connection = undefined;
  connectionLoading = true;
  $("api-key").value = "";
  $("model").value = provider.model;
  $("provider-key-link").href = provider.keys;
  $("key-status").textContent = "Checking for a saved key…";
  controls();
  try {
    const saved = await getAIConnection(id);
    if (id !== $("provider").value) return;
    connection = saved;
    $("model").value = saved?.model ?? provider.model;
    $("api-key").placeholder = saved ? "Enter a new key to replace the saved key" : "Enter your API key";
    $("key-status").textContent = saved ? `A key is saved for ${provider.name}.` : "";
  } finally {
    if (id === $("provider").value) {
      connectionLoading = false;
      controls();
    }
  }
}

async function changeConnection(remove = false) {
  const id = $("provider").value;
  const key = $("api-key").value.trim() || connection?.key;
  const model = $("model").value.trim() || selectedProvider().model;
  if (!remove && !key) throw new Error("Enter your provider API key first.");
  if (!remove && !/^[a-z0-9_.:-]{1,120}$/i.test(model)) throw new Error("Enter a valid model ID.");
  connectionLoading = true;
  controls();
  try {
    await saveAIConnection(id, remove ? null : { key, model });
    const origin = selectedProvider().origin;
    await loadConnection();
    if (remove) await chrome.permissions.remove({ origins: [origin] });
  } finally {
    connectionLoading = false;
    controls();
  }
}

function showMode(manual) {
  $("api-panel").hidden = manual;
  $("manual-panel").hidden = !manual;
  $("api-mode").setAttribute("aria-pressed", String(!manual));
  $("manual-mode").setAttribute("aria-pressed", String(manual));
  errorMessage();
}

function showSuggestions(assignments, ignored = 0) {
  suggestions = assignments;
  $("review").hidden = !assignments.length;
  const posts = new Map(library.posts.map((post) => [post.tweetId, post]));
  const fragment = document.createDocumentFragment();
  for (const { tweetId, category, tags } of assignments) {
    const row = document.createElement("tr");
    const post = posts.get(tweetId);
    const snippet = post?.content.trim().replace(/\s+/g, " ").slice(0, 135);
    for (const value of [snippet || (post?.username ? `@${post.username}` : tweetId), category, tags.join(", ")]) {
      const cell = document.createElement("td");
      cell.textContent = value;
      row.append(cell);
    }
    fragment.append(row);
  }
  $("suggestions").replaceChildren(fragment);
  const total = count.format(assignments.length);
  $("review-summary").textContent = `${total} ${assignments.length === 1 ? "suggestion" : "suggestions"} ready to apply.${ignored ? ` ${count.format(ignored)} outside the current scope were skipped.` : ""}`;
  controls();
}

async function generate() {
  const provider = selectedProvider();
  const credentials = connection;
  if (!credentials || run) return;
  // Chrome requires this call to be made directly from the click gesture.
  const permission = chrome.permissions.request({ origins: [provider.origin] });
  const operation = new AbortController();
  run = operation;
  const results = [];
  errorMessage();
  showSuggestions([]);
  showStatus(`Connecting to ${provider.name}…`);
  try {
    if (!await permission) throw new Error(`Allow access to ${provider.name} to generate suggestions.`);
    await loadLibrary();
    const data = currentData();
    const bookmarks = data.bookmarks.map((post) => ({ ...post, text: post.text.slice(0, 1500) }));
    if (!bookmarks.length) throw new Error("There are no bookmarks in this scope.");
    const knownTags = new Set(data.knownTags);
    for (let start = 0; start < bookmarks.length; start += BATCH_SIZE) {
      operation.signal.throwIfAborted();
      const batch = bookmarks.slice(start, start + BATCH_SIZE);
      showStatus(`${count.format(start)} of ${count.format(bookmarks.length)} bookmarks organized…`);
      const assignments = await requestAssignments(provider, credentials,
        { ...data, knownTags: [...knownTags].slice(-300), bookmarks: batch }, operation.signal);
      results.push(...assignments);
      for (const { tags } of assignments) tags.forEach((tag) => knownTags.add(tag));
    }
    showStatus("Suggestions are ready to review.");
  } catch (error) {
    if (operation.signal.aborted) showStatus("Stopped. You can review suggestions from completed batches.");
    else {
      errorMessage(error);
      showStatus(results.length ? "Completed batches are ready to review." : "");
    }
  } finally {
    run = undefined;
    showSuggestions(results);
    if (results.length) $("review").scrollIntoView({ block: "nearest" });
  }
}

function downloadData() {
  const data = currentData();
  const blob = new Blob([JSON.stringify(data, null, 2)], { type: "application/json" });
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = "xbook-organization-input.json";
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
  showStatus(`Exported ${count.format(data.bookmarks.length)} bookmarks.`);
}

async function reviewResponse() {
  const file = $("response-file").files[0];
  const text = $("response").value.trim() || await file?.text();
  if (!text) throw new Error("Paste the AI response or choose a JSON file first.");
  await loadLibrary();
  const data = currentData();
  const allowedIds = new Set(data.bookmarks.map(({ tweetId }) => tweetId));
  const assignments = parseAssignments(text, data.categories);
  const matched = assignments.filter(({ tweetId }) => allowedIds.has(tweetId));
  if (!matched.length) throw new Error("None of those bookmark IDs match the current scope.");
  showSuggestions(matched, assignments.length - matched.length);
  showStatus("");
  $("review").scrollIntoView({ block: "nearest" });
}

async function applySuggestions() {
  applying = true;
  controls();
  try {
    const { updated, skipped } = await applyOrganization(suggestions, $("scope").value);
    showSuggestions([]);
    await loadLibrary();
    showStatus(`Updated ${count.format(updated)} ${updated === 1 ? "bookmark" : "bookmarks"}.${skipped ? ` ${count.format(skipped)} moved out of scope and were skipped.` : ""}`);
  } finally {
    applying = false;
    controls();
  }
}

function perform(action) {
  errorMessage();
  Promise.resolve().then(action).catch(errorMessage);
}

for (const [id, provider] of Object.entries(PROVIDERS)) $("provider").add(new Option(provider.name, id));
$("prompt").value = ORGANIZE_PROMPT;
$("provider").addEventListener("change", () => perform(loadConnection));
$("connection-form").addEventListener("submit", (event) => {
  event.preventDefault();
  perform(changeConnection);
});
$("remove-key").addEventListener("click", () => perform(() => changeConnection(true)));
$("api-mode").addEventListener("click", () => showMode(false));
$("manual-mode").addEventListener("click", () => showMode(true));
$("generate").addEventListener("click", () => generate().catch(errorMessage));
$("cancel-run").addEventListener("click", () => { run?.abort(); controls(); });
$("scope").addEventListener("change", () => {
  errorMessage();
  showStatus("");
  showSuggestions([]);
  perform(loadLibrary);
});
$("copy-prompt").addEventListener("click", async () => {
  errorMessage();
  try {
    await navigator.clipboard.writeText(ORGANIZE_PROMPT);
    showStatus("Prompt copied.");
  } catch {
    $("prompt").focus();
    $("prompt").select();
    showStatus("Prompt selected. Use your browser’s copy shortcut.");
  }
});
$("export-data").addEventListener("click", () => perform(downloadData));
$("response-file").addEventListener("change", () => { if ($("response-file").files.length) $("response").value = ""; });
$("review-response").addEventListener("click", () => perform(reviewResponse));
$("apply").addEventListener("click", () => perform(applySuggestions));
$("discard").addEventListener("click", () => { showSuggestions([]); showStatus("Suggestions discarded."); });
perform(() => Promise.all([loadLibrary(), loadConnection()]));
