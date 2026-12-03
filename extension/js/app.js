// The export page: connect, pick conversations, export.

import { DiscordClient, avatarUrl, displayName, fullName, isAbort } from "./discord.js";
import { runExport } from "./run.js";

const api = globalThis.browser || globalThis.chrome;
const $ = (id) => document.getElementById(id);
const fmt = (n) => Number(n).toLocaleString();

let client = null;
let channels = [];
const selected = new Set();
let running = null;
let lastDownload = null;

// ── helpers ──────────────────────────────────────────────────────────────────

function el(tag, attrs = {}, ...children) {
  const node = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (k === "class") node.className = v;
    else if (k.startsWith("on")) node.addEventListener(k.slice(2), v);
    else if (v !== false && v !== null && v !== undefined) node.setAttribute(k, v === true ? "" : v);
  }
  for (const c of children.flat()) if (c !== null && c !== undefined && c !== false) node.append(c);
  return node;
}

function log(message) {
  const list = $("log");
  list.append(el("li", {}, `${new Date().toLocaleTimeString()}  ${message}`));
  while (list.children.length > 1000) list.firstChild.remove();
  list.scrollTop = list.scrollHeight;
}

function setStatus(text, isError = false) {
  const s = $("connect-status");
  s.textContent = text;
  s.className = isError ? "status error" : "status";
}

function download({ filename, parts, mime }) {
  const url = URL.createObjectURL(new Blob(parts, { type: mime }));
  const a = el("a", { href: url, download: filename });
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 120000);
}

// Saved only for this browser session (cleared when the browser closes).
const session = api.storage && api.storage.session;
async function saveToken(token) {
  if (session) await session.set({ token }).catch(() => {});
}
async function loadToken() {
  if (!session) return null;
  try {
    return (await session.get("token")).token || null;
  } catch {
    return null;
  }
}
async function clearToken() {
  if (session) await session.remove("token").catch(() => {});
}

// ── connecting ───────────────────────────────────────────────────────────────

const HOSTS = ["https://discord.com/*", "https://cdn.discordapp.com/*", "https://media.discordapp.net/*"];

// Firefox asks for site access separately; Chrome grants it at install.
// Must be the first thing a click handler waits for: Firefox only shows the
// prompt in direct response to a click. If access is already granted, this
// returns true without asking.
function ensureSiteAccess() {
  if (!api.permissions) return Promise.resolve(true);
  return api.permissions.request({ origins: HOSTS });
}

// Reload the Discord tab (or open one) and read the login it sends with its
// own requests to Discord. The value stays in this page.
async function captureLogin(timeoutMs = 45000) {
  const me = await api.tabs.getCurrent();
  const tabs = await api.tabs.query({ url: "https://discord.com/*" });
  let openedTab = null;

  return new Promise((resolve, reject) => {
    let timer;
    const listener = (details) => {
      if (details.tabId < 0 || (me && details.tabId === me.id)) return;
      const header = (details.requestHeaders || []).find((h) => h.name.toLowerCase() === "authorization");
      const value = header && header.value;
      if (!value || /^(Bot|Bearer) /i.test(value) || value === "undefined" || value === "null") return;
      cleanup();
      resolve(value);
    };
    const cleanup = () => {
      clearTimeout(timer);
      api.webRequest.onBeforeSendHeaders.removeListener(listener);
      if (openedTab && me) api.tabs.update(me.id, { active: true }).catch(() => {});
    };
    api.webRequest.onBeforeSendHeaders.addListener(listener, { urls: ["https://discord.com/api/*"] }, ["requestHeaders"]);
    timer = setTimeout(() => {
      cleanup();
      reject(new Error(openedTab
        ? "Didn't see a Discord login. In the Discord tab that opened, log in, then come back and click Connect again."
        : "Didn't see a Discord login. Check that you're logged in to Discord in your other tab, then click Connect again."));
    }, timeoutMs);

    if (tabs.length) {
      api.tabs.reload(tabs[0].id);
    } else {
      api.tabs.create({ url: "https://discord.com/channels/@me", active: true }).then((t) => (openedTab = t));
    }
  });
}

async function connectWith(token) {
  const c = new DiscordClient(token, { log });
  const me = await c.getCurrentUser();
  client = c;
  await saveToken(c.token);
  $("connect-form").hidden = true;
  $("connected").hidden = false;
  $("me-avatar").src = avatarUrl(me, 80);
  $("me-name").textContent = displayName(me);
  $("me-username").textContent = `@${fullName(me)}`;
  setStatus("");
  await loadChannels();
}

$("risk-ok").checked = localStorage.getItem("risk-ok") === "1";
$("risk-ok").addEventListener("change", () => localStorage.setItem("risk-ok", $("risk-ok").checked ? "1" : "0"));

function checkRisk() {
  if ($("risk-ok").checked) return true;
  setStatus("Tick “I understand” first.", true);
  $("risk-ok").focus();
  return false;
}

$("connect-button").addEventListener("click", async () => {
  if (!checkRisk()) return;
  const button = $("connect-button");
  button.disabled = true;
  try {
    if (!(await ensureSiteAccess())) throw new Error("The extension needs access to discord.com to read your messages. Click Connect again and allow it.");
    setStatus("Reloading your Discord tab to pick up the login… (this can take a few seconds)");
    const token = await captureLogin();
    setStatus("Checking…");
    await connectWith(token);
  } catch (e) {
    setStatus(e.message, true);
  } finally {
    button.disabled = false;
  }
});

$("token-form").addEventListener("submit", async (event) => {
  event.preventDefault();
  if (!checkRisk()) return;
  const token = $("token-input").value.trim();
  if (!token) return;
  try {
    if (!(await ensureSiteAccess())) throw new Error("The extension needs access to discord.com to read your messages.");
    setStatus("Checking…");
    await connectWith(token);
    $("token-input").value = "";
  } catch (e) {
    setStatus(e.status === 401 ? "Discord didn't accept that token. Check you copied all of it." : e.message, true);
  }
});

$("disconnect-button").addEventListener("click", async () => {
  if (running) running.abort();
  client = null;
  channels = [];
  selected.clear();
  await clearToken();
  $("connect-form").hidden = false;
  $("connected").hidden = true;
  $("pick-card").hidden = true;
  $("options-card").hidden = true;
  setStatus("Disconnected. The extension no longer holds your login.");
});

// ── conversations ────────────────────────────────────────────────────────────

async function loadChannels() {
  $("pick-card").hidden = false;
  $("options-card").hidden = false;
  $("channel-list").replaceChildren(el("li", { class: "empty" }, "Loading your conversations…"));
  try {
    channels = await client.getDirectMessageChannels();
  } catch (e) {
    $("channel-list").replaceChildren(el("li", { class: "empty" }, `Couldn't load your conversations: ${e.message}`));
    if (e.fatal) $("disconnect-button").click();
    return;
  }
  for (const id of [...selected]) if (!channels.some((c) => c.id === id)) selected.delete(id);
  renderChannels();
}

function renderChannels() {
  const q = $("filter").value.trim().toLowerCase();
  const shown = channels.filter((c) => !q || c.name.toLowerCase().includes(q) || c.recipients.some((u) => fullName(u).toLowerCase().includes(q)));
  const list = $("channel-list");
  if (!shown.length) {
    list.replaceChildren(el("li", { class: "empty" }, channels.length ? "No conversations match." : "You have no direct messages."));
  } else {
    list.replaceChildren(...shown.map((c) => {
      const first = c.recipients[0];
      const meta = [
        c.isGroup ? `Group · ${c.recipients.length + 1} people` : first ? `@${fullName(first)}` : "",
        c.lastActivity ? `last message ${c.lastActivity.toLocaleDateString(undefined, { year: "numeric", month: "short", day: "numeric" })}` : "no messages",
      ].filter(Boolean).join(" · ");
      return el("li", {}, el("label", {},
        el("input", { type: "checkbox", checked: selected.has(c.id), onchange: (e) => {
          if (e.target.checked) selected.add(c.id);
          else selected.delete(c.id);
          updateCount();
        } }),
        el("img", { class: "avatar", src: first && !c.isGroup ? avatarUrl(first, 64) : "icons/icon48.png", alt: "", width: 32, height: 32, loading: "lazy" }),
        el("span", {}, el("span", { class: "name" }, c.name), el("br"), el("span", { class: "meta" }, meta))
      ));
    }));
  }
  updateCount();
}

function updateCount() {
  const n = selected.size;
  $("selected-count").textContent = n ? `${fmt(n)} conversation${n === 1 ? "" : "s"} selected.` : "Tick the conversations to export.";
  $("export-button").textContent = n ? `Export ${fmt(n)} conversation${n === 1 ? "" : "s"}` : "Export";
  $("export-button").disabled = !n || !!running;
}

$("filter").addEventListener("input", renderChannels);
$("select-all").addEventListener("click", () => {
  const q = $("filter").value.trim().toLowerCase();
  for (const c of channels) if (!q || c.name.toLowerCase().includes(q)) selected.add(c.id);
  renderChannels();
});
$("select-none").addEventListener("click", () => {
  selected.clear();
  renderChannels();
});
$("refresh").addEventListener("click", loadChannels);

// ── exporting ────────────────────────────────────────────────────────────────

function setProgress(status, fraction, detail) {
  if (status !== undefined) $("progress-status").textContent = status;
  if (fraction !== undefined) $("progress-bar").value = Math.max(0, Math.min(1, fraction));
  if (detail !== undefined) $("progress-detail").textContent = detail;
}

function localMidnight(day) {
  const [y, m, d] = day.split("-").map(Number);
  return new Date(y, m - 1, d);
}

window.addEventListener("beforeunload", (e) => {
  if (running) {
    e.preventDefault();
    e.returnValue = "";
  }
});

$("export-form").addEventListener("submit", async (event) => {
  event.preventDefault();
  if (running || !client || !selected.size) return;
  const format = document.querySelector('input[name="format"]:checked').value;
  const afterDay = $("after").value;
  const beforeDay = $("before").value;
  if (afterDay && beforeDay && beforeDay < afterDay) {
    alert("The “To” date is before the “From” date.");
    return;
  }
  const after = afterDay ? localMidnight(afterDay) : undefined;
  const before = beforeDay ? new Date(localMidnight(beforeDay).getTime() + 86400000) : undefined;
  const withFiles = $("with-files").checked;
  // Keep the list's order (most recent first).
  const chosen = channels.filter((c) => selected.has(c.id));

  running = new AbortController();
  lastDownload = null;
  $("progress-card").hidden = false;
  $("progress-title").lastChild.textContent = " Exporting";
  $("stop-button").hidden = false;
  $("download-again").hidden = true;
  $("result-notes").replaceChildren();
  $("log").replaceChildren();
  updateCount();
  $("progress-card").scrollIntoView({ behavior: "smooth", block: "start" });

  try {
    const { results, download: dl, stopped } = await runExport(client, chosen, {
      format, after, before, withFiles, signal: running.signal, log,
      onProgress: ({ index, total, channel, fraction, detail }) => {
        setProgress(`${total > 1 ? `Conversation ${index + 1} of ${total}: ` : ""}${channel.name}`, (index + fraction) / total, detail);
      },
    });
    finish(results, dl, stopped);
  } catch (e) {
    if (!isAbort(e)) {
      setProgress("Something went wrong.", undefined, e.message);
      log(`Error: ${e.message}`);
      if (e.fatal) $("disconnect-button").click();
    }
  } finally {
    running = null;
    $("stop-button").hidden = true;
    $("progress-title").lastChild.textContent = " Export";
    updateCount();
  }
});

function finish(results, dl, stopped) {
  const ok = results.filter((r) => !r.error);
  const failed = results.filter((r) => r.error);
  const total = ok.reduce((n, r) => n + r.count, 0);
  const missing = ok.reduce((n, r) => n + (r.missingFiles || 0), 0);
  lastDownload = dl;
  if (dl) download(dl);
  setProgress(
    stopped
      ? dl ? `Stopped. Saved the ${fmt(ok.length)} conversation${ok.length === 1 ? "" : "s"} finished so far.` : "Stopped before anything was finished."
      : `Done: ${fmt(total)} message${total === 1 ? "" : "s"} from ${fmt(ok.length)} conversation${ok.length === 1 ? "" : "s"}.`,
    stopped ? undefined : 1,
    dl ? `Saved as “${dl.filename}” in your Downloads folder.${dl.filename.endsWith(".zip") ? " Unzip it (double-click on most computers) to open the files." : ""}` : ""
  );
  $("download-again").hidden = !dl;
  const notes = [];
  if (failed.length) {
    notes.push(el("div", { class: "notice error" }, `${failed.length} conversation${failed.length === 1 ? " was" : "s were"} skipped:`,
      el("ul", {}, failed.map((r) => el("li", {}, `${r.channel.name}: ${r.error}`)))));
  }
  if (missing) notes.push(el("p", { class: "notice" }, `${fmt(missing)} file${missing === 1 ? "" : "s"} couldn't be downloaded; the export links to ${missing === 1 ? "it" : "them"} instead. Details below.`));
  const empty = ok.filter((r) => r.count === 0);
  if (empty.length && ok.length) notes.push(el("p", { class: "hint" }, `No messages${$("after").value || $("before").value ? " in those dates" : ""} in: ${empty.map((r) => r.channel.name).join(", ")}.`));
  $("result-notes").replaceChildren(...notes);
}

$("stop-button").addEventListener("click", () => running && running.abort());
$("download-again").addEventListener("click", () => lastDownload && download(lastDownload));

// ── start ────────────────────────────────────────────────────────────────────

(async () => {
  const token = await loadToken();
  if (!token) return;
  try {
    setStatus("Reconnecting…");
    await connectWith(token);
  } catch (e) {
    await clearToken();
    setStatus("");
  }
})();
