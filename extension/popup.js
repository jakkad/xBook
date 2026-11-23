const $ = (id) => document.getElementById(id);
const busyPhases = new Set(["connecting", "scanning", "saving"]);
const formatCount = new Intl.NumberFormat();
const formatDate = new Intl.DateTimeFormat(undefined, { dateStyle: "medium", timeStyle: "short" });
let current = { phase: "idle" };
let lastSuccess;
let lastAttempt;
let actionPending = false;

const copy = {
  idle: ["Ready to sync", "Sign in to X and run your first sync."],
  connecting: ["Connecting", "Opening your local library."],
  scanning: ["Reading bookmarks", "Checking all pages for additions and removals."],
  saving: ["Updating library", "Applying changes to your bookmark library."],
  done: ["Library up to date", "All available bookmark pages were checked."],
  counted: ["Bookmark count complete", "All available bookmark pages were counted."],
  stopped: ["Scan stopped", "Your library was left as it was."],
  error: ["Sync couldn’t finish", "Check that you’re signed in to X and try again."],
};

function render() {
  const { phase, found, added, removed, pending, error } = current;
  const busy = busyPhases.has(phase);
  document.body.dataset.phase = phase;
  $("status").textContent = pending ? "Removals need another check" : copy[phase][0];
  $("detail").textContent = error || (pending
    ? `${formatCount.format(pending)} missing. A second complete scan will confirm the removals.`
    : copy[phase][1]);
  for (const [key, value] of Object.entries({ found, added, removed })) {
    $(key).textContent = Number.isInteger(value) ? formatCount.format(value) : "—";
  }
  $("sync").disabled = busy || actionPending;
  $("count").hidden = busy;
  $("count").disabled = actionPending;
  $("stop").hidden = !busy || phase === "saving";
  $("stop").disabled = actionPending;
  $("last-sync").textContent = lastSuccess
    ? `Last completed ${formatDate.format(lastSuccess.at)} · @${lastSuccess.account}`
    : "No completed sync yet";
}

async function request(type, data = {}) {
  const response = await chrome.runtime.sendMessage({ type, ...data });
  if (response?.error) throw new Error(response.error);
  return response;
}

async function runAction(type) {
  actionPending = true;
  render();
  try {
    const { status } = await request(type);
    current = status;
  } catch (error) {
    current = { phase: "error", error: error.message };
  } finally {
    actionPending = false;
    render();
  }
}

$("sync").addEventListener("click", () => runAction("START_SYNC"));
$("count").addEventListener("click", () => runAction("COUNT_BOOKMARKS"));
$("stop").addEventListener("click", () => runAction("STOP_SYNC"));
$("settings").addEventListener("submit", async (event) => {
  event.preventDefault();
  const status = $("settings-status");
  try {
    await request("SAVE_SETTINGS", {
      autoSync: $("auto-sync").checked,
    });
    status.textContent = "Settings saved.";
  } catch (error) {
    status.textContent = error.message;
  }
});

chrome.storage.onChanged.addListener((changes, area) => {
  if (area === "local") {
    if (changes.lastSuccess) lastSuccess = changes.lastSuccess.newValue;
    if (changes.lastAttempt) lastAttempt = changes.lastAttempt.newValue;
  }
  if (area === "session" && changes.job) {
    current = changes.job.newValue ?? lastAttempt ?? { phase: "idle" };
  }
  render();
});

request("OPEN_POPUP").then(({ status, settings }) => {
  current = status;
  lastAttempt = settings.lastAttempt;
  lastSuccess = settings.lastSuccess;
  $("auto-sync").checked = settings.autoSync;
  render();
}).catch((error) => {
  current = { phase: "error", error: error.message };
  render();
});
