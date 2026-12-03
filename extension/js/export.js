// Turn Discord messages into export files: HTML, plain text, CSV and JSON.
//
// The plain text, CSV and JSON layouts follow DiscordChatExporter's (MIT,
// Copyright (c) 2017-2026 Oleksii Holub, https://github.com/Tyrrrz/DiscordChatExporter),
// so tools written for its exports can read these too.

import { avatarUrl, displayName, fullName } from "./discord.js";

export const FORMATS = {
  html: { ext: "html", label: "Web page (HTML)", mime: "text/html" },
  txt: { ext: "txt", label: "Plain text", mime: "text/plain" },
  csv: { ext: "csv", label: "Spreadsheet (CSV)", mime: "text/csv" },
  json: { ext: "json", label: "JSON", mime: "application/json" },
};

const TYPE_NAMES = {
  0: "Default", 1: "RecipientAdd", 2: "RecipientRemove", 3: "Call", 4: "ChannelNameChange",
  5: "ChannelIconChange", 6: "ChannelPinnedMessage", 7: "GuildMemberJoin", 18: "ThreadCreated",
  19: "Reply", 20: "ChatInputCommand", 21: "ThreadStarterMessage", 46: "PollResult",
};

// ── small helpers ────────────────────────────────────────────────────────────

const pad = (n, w = 2) => String(n).padStart(w, "0");

// ISO-8601 in local time with the UTC offset, e.g. 2024-03-15T14:05:00.000-04:00.
export function isoLocal(date) {
  if (!date) return null;
  const d = date instanceof Date ? date : new Date(date);
  if (Number.isNaN(d.getTime())) return null;
  const off = -d.getTimezoneOffset();
  const sign = off >= 0 ? "+" : "-";
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}.${pad(d.getMilliseconds(), 3)}${sign}${pad(Math.floor(Math.abs(off) / 60))}:${pad(Math.abs(off) % 60)}`;
}

export function readableDate(date) {
  const d = date instanceof Date ? date : new Date(date);
  return d.toLocaleString(undefined, { year: "numeric", month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
}

export function escapeHtml(s) {
  return String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
}

// Only web links and relative paths (downloaded files) are allowed in links.
function safeUrl(url) {
  if (!url) return "";
  const s = String(url).trim();
  if (/^https?:\/\//i.test(s)) return s;
  if (!/^[a-z][a-z0-9+.-]*:/i.test(s) && !s.startsWith("//")) return s;
  return "";
}

export function safeFileName(s) {
  return String(s).replace(/[\\/:*?"<>|\u0000-\u001f]/g, "_").replace(/\s+/g, " ").trim().slice(0, 150) || "file";
}

export function exportBaseName(channel) {
  return safeFileName(`Direct Messages - ${channel.name} [${channel.id}]`);
}

export function isSystemNotification(m) {
  return m.type >= 1 && m.type <= 18;
}

function formatBytes(n) {
  if (!Number.isFinite(n)) return "";
  const units = ["bytes", "KB", "MB", "GB"];
  let i = 0;
  while (n >= 1024 && i < units.length - 1) {
    n /= 1024;
    i++;
  }
  return `${i ? n.toFixed(2) : n} ${units[i]}`;
}

function snapshot(m) {
  const s = m.message_snapshots && m.message_snapshots[0] && m.message_snapshots[0].message;
  return s || null;
}

// What a system message says, as in DiscordChatExporter's GetFallbackContent.
export function systemText(m) {
  const mentioned = (m.mentions || [])[0];
  switch (m.type) {
    case 1:
      return `Added ${mentioned ? displayName(mentioned) : "someone"} to the group.`;
    case 2:
      return !mentioned || mentioned.id === m.author.id ? "Left the group." : `Removed ${displayName(mentioned)} from the group.`;
    case 3: {
      const ended = m.call && m.call.ended_timestamp;
      if (!ended) return "Started a call.";
      const minutes = Math.max(0, Math.round((Date.parse(ended) - Date.parse(m.timestamp)) / 60000));
      return `Started a call that lasted ${minutes.toLocaleString()} minute${minutes === 1 ? "" : "s"}.`;
    }
    case 4:
      return `Changed the channel name: ${m.content}`;
    case 5:
      return "Changed the channel icon.";
    case 6:
      return "Pinned a message.";
    case 7:
      return "Joined the server.";
    default:
      return m.content || "";
  }
}

// ── markdown as plain text (TXT and CSV) ─────────────────────────────────────

// Like DiscordChatExporter's plain-text formatting: mentions become @names,
// custom emoji :names:, and timestamps readable dates.
export function plainText(text, m) {
  const users = new Map((m.mentions || []).map((u) => [u.id, u]));
  return String(text || "")
    .replace(/<@!?(\d+)>/g, (_, id) => `@${users.has(id) ? displayName(users.get(id)) : "Unknown"}`)
    .replace(/<@&(\d+)>/g, "@role")
    .replace(/<#(\d+)>/g, "#channel")
    .replace(/<a?:(\w+):\d+>/g, ":$1:")
    .replace(/<t:(-?\d+)(?::[tTdDfFR])?>/g, (_, s) => readableDate(new Date(Number(s) * 1000)));
}

// ── markdown as HTML ─────────────────────────────────────────────────────────

// A careful subset of Discord's markdown. Everything is escaped first; code is
// set aside so nothing inside it is formatted.
export function markdownToHtml(text, m, ctx = {}) {
  const users = new Map((m && m.mentions || []).map((u) => [u.id, u]));
  const held = [];
  const hold = (html) => `\u0000${held.push(html) - 1}\u0000`;
  let s = String(text || "");

  s = s.replace(/```(?:([\w+-]+)\n)?([\s\S]*?)```/g, (_, lang, code) => hold(`<pre class="code-block">${escapeHtml(code.replace(/^\n|\n$/g, ""))}</pre>`));
  s = s.replace(/`([^`\n]+)`/g, (_, code) => hold(`<code>${escapeHtml(code)}</code>`));

  // Discord tokens, before escaping turns < into &lt;.
  s = s.replace(/<a?:(\w+):(\d+)>/g, (tok, name, id) => {
    const animated = tok.startsWith("<a:");
    const url = `https://cdn.discordapp.com/emojis/${id}.${animated ? "gif" : "png"}`;
    return hold(`<img class="emoji" src="${escapeHtml(ctx.asset ? ctx.asset(url) : url)}" alt=":${escapeHtml(name)}:" title=":${escapeHtml(name)}:">`);
  });
  s = s.replace(/<@!?(\d+)>/g, (_, id) => hold(`<span class="mention">@${escapeHtml(users.has(id) ? displayName(users.get(id)) : "Unknown")}</span>`));
  s = s.replace(/<@&(\d+)>/g, () => hold(`<span class="mention">@role</span>`));
  s = s.replace(/<#(\d+)>/g, () => hold(`<span class="mention">#channel</span>`));
  s = s.replace(/<t:(-?\d+)(?::[tTdDfFR])?>/g, (_, sec) => {
    const d = new Date(Number(sec) * 1000);
    return hold(`<span class="timestamp" title="${escapeHtml(isoLocal(d))}">${escapeHtml(readableDate(d))}</span>`);
  });
  // Links: [text](url) and bare URLs.
  s = s.replace(/\[([^\]\n]+)\]\(<?(https?:\/\/[^\s)>]+)>?\)/g, (_, label, url) => hold(`<a href="${escapeHtml(url)}">${escapeHtml(label)}</a>`));
  s = s.replace(/<?(https?:\/\/[^\s<>]+[^\s<>.,:;"')\]!?])>?/g, (_, url) => hold(`<a href="${escapeHtml(url)}">${escapeHtml(url)}</a>`));

  s = escapeHtml(s);

  // Inline styles.
  s = s
    .replace(/\|\|([\s\S]+?)\|\|/g, '<span class="spoiler">$1</span>')
    .replace(/\*\*\*([\s\S]+?)\*\*\*/g, "<strong><em>$1</em></strong>")
    .replace(/\*\*([\s\S]+?)\*\*/g, "<strong>$1</strong>")
    .replace(/__([\s\S]+?)__/g, "<u>$1</u>")
    .replace(/(^|[^\w*])\*(?!\s)([^*\n]+?)\*(?!\w)/g, "$1<em>$2</em>")
    .replace(/(^|\W)_(?!\s)([^_\n]+?)_(?!\w)/g, "$1<em>$2</em>")
    .replace(/~~([\s\S]+?)~~/g, "<s>$1</s>");

  // Lines: headings, small text and quotes are blocks; other lines are joined
  // with line breaks.
  const lines = s.split("\n");
  const out = []; // { html, block }
  let quote = [];
  const flushQuote = () => {
    if (quote.length) out.push({ html: `<blockquote>${quote.join("<br>")}</blockquote>`, block: true });
    quote = [];
  };
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const big = /^&gt;&gt;&gt; ?([\s\S]*)$/.exec(line);
    if (big) {
      flushQuote();
      quote = [big[1], ...lines.slice(i + 1)];
      break;
    }
    const q = /^&gt; ?(.*)$/.exec(line);
    if (q) {
      quote.push(q[1]);
      continue;
    }
    flushQuote();
    const h = /^(#{1,3}) (.+)$/.exec(line);
    const sub = /^-# (.+)$/.exec(line);
    if (h) out.push({ html: `<span class="h${h[1].length}">${h[2]}</span>`, block: true });
    else if (sub) out.push({ html: `<span class="subtext">${sub[1]}</span>`, block: true });
    else out.push({ html: line, block: false });
  }
  flushQuote();
  s = out.map((x, i) => (i > 0 && !x.block && !out[i - 1].block ? "<br>" : "") + x.html).join("");

  return s.replace(/\u0000(\d+)\u0000/g, (_, i) => held[Number(i)]);
}

// ── assets ───────────────────────────────────────────────────────────────────

// Files worth saving alongside an export: attachments (whose links expire),
// and stickers. Returns [{ url, name }].
export function assetsToDownload(messages) {
  const out = [];
  const add = (url, name) => url && out.push({ url, name });
  for (const m of messages) {
    for (const a of [...(m.attachments || []), ...((snapshot(m) || {}).attachments || [])]) add(a.url, `${a.id}-${a.filename}`);
  }
  return out;
}

// ── one conversation ─────────────────────────────────────────────────────────

// channel: from normaliseChannel; messages: raw Discord messages, oldest first.
// options: { format, after, before, exportedAt, asset(url) -> url or path }
export function exportConversation(channel, messages, options) {
  const ctx = { asset: options.asset || ((u) => u), after: options.after, before: options.before, exportedAt: options.exportedAt || new Date() };
  switch (options.format) {
    case "txt":
      return toText(channel, messages, ctx);
    case "csv":
      return toCsv(messages, ctx);
    case "json":
      return toJson(channel, messages, ctx);
    default:
      return toHtml(channel, messages, ctx);
  }
}

function rangeLines(ctx) {
  const lines = [];
  if (ctx.after) lines.push(`After: ${readableDate(ctx.after)}`);
  if (ctx.before) lines.push(`Before: ${readableDate(ctx.before)}`);
  return lines;
}

// Plain text, in DiscordChatExporter's layout.
function toText(channel, messages, ctx) {
  const rule = "=".repeat(62);
  const out = [rule, "Guild: Direct Messages", `Channel: ${channel.name}`, ...rangeLines(ctx), rule, ""];
  const embedLines = (embeds, m) => {
    const lines = [];
    for (const e of embeds || []) {
      lines.push("{Embed}");
      if (e.author && e.author.name) lines.push(e.author.name);
      if (e.url) lines.push(e.url);
      if (e.title) lines.push(plainText(e.title, m));
      if (e.description) lines.push(plainText(e.description, m));
      for (const f of e.fields || []) {
        if (f.name) lines.push(plainText(f.name, m));
        if (f.value) lines.push(plainText(f.value, m));
      }
      if (e.thumbnail && e.thumbnail.url) lines.push(ctx.asset(e.thumbnail.proxy_url || e.thumbnail.url));
      if (e.image && e.image.url) lines.push(ctx.asset(e.image.proxy_url || e.image.url));
      if (e.footer && e.footer.text) lines.push(e.footer.text);
      lines.push("");
    }
    return lines;
  };
  const attachmentLines = (attachments) => (attachments && attachments.length ? ["{Attachments}", ...attachments.map((a) => ctx.asset(a.url)), ""] : []);
  const stickerLines = (stickers) => (stickers && stickers.length ? ["{Stickers}", ...stickers.map(stickerUrl), ""] : []);

  for (const m of messages) {
    out.push(`[${readableDate(m.timestamp)}] ${fullName(m.author)}${m.pinned ? " (pinned)" : ""}`);
    out.push(isSystemNotification(m) ? systemText(m) : plainText(m.content, m));
    if (m.poll) out.push(pollText(m.poll));
    out.push("");
    const snap = snapshot(m);
    if (snap) {
      out.push("{Forwarded Message}");
      if (snap.content) out.push(plainText(snap.content, snap));
      if (snap.timestamp) out.push(`Originally sent: ${readableDate(snap.timestamp)}`);
      out.push(...attachmentLines(snap.attachments), ...embedLines(snap.embeds, snap), ...stickerLines(snap.sticker_items), "");
    }
    out.push(...attachmentLines(m.attachments), ...embedLines(m.embeds, m), ...stickerLines(m.sticker_items));
    if (m.reactions && m.reactions.length) {
      out.push("{Reactions}");
      out.push(m.reactions.map((r) => emojiName(r.emoji) + (r.count > 1 ? ` (${r.count})` : "")).join(" "));
    }
    out.push("");
  }
  out.push(rule, `Exported ${messages.length.toLocaleString("en-US")} message(s)`, rule, "");
  return out.join("\n");
}

function pollText(poll) {
  const q = (poll.question && poll.question.text) || "";
  const answers = (poll.answers || []).map((a) => `- ${(a.poll_media && a.poll_media.text) || ""}`);
  return ["{Poll}", q, ...answers].join("\n");
}

function emojiName(e) {
  if (!e) return "";
  return e.id ? `:${e.name}:` : e.name;
}

function stickerUrl(s) {
  const ext = s.format_type === 4 ? "gif" : s.format_type === 3 ? "json" : "png";
  return `https://media.discordapp.net/stickers/${s.id}.${ext}`;
}

// CSV, in DiscordChatExporter's layout: every field quoted.
function toCsv(messages, ctx) {
  const q = (v) => `"${String(v ?? "").replace(/"/g, '""')}"`;
  const rows = ["AuthorID,Author,Date,Content,Attachments,Reactions"];
  for (const m of messages) {
    rows.push([
      q(m.author.id),
      q(fullName(m.author)),
      q(isoLocal(m.timestamp)),
      q(isSystemNotification(m) ? systemText(m) : plainText(m.content, m)),
      q((m.attachments || []).map((a) => ctx.asset(a.url)).join(",")),
      q((m.reactions || []).map((r) => `${emojiName(r.emoji)} (${r.count})`).join(",")),
    ].join(","));
  }
  // BOM so Excel reads emoji and accents correctly.
  return "﻿" + rows.join("\r\n") + "\r\n";
}

// JSON, in DiscordChatExporter's shape.
function toJson(channel, messages, ctx) {
  const user = (u) => ({
    id: u.id,
    name: u.username,
    discriminator: u.discriminator && u.discriminator !== "0" ? u.discriminator.padStart(4, "0") : "0000",
    nickname: displayName(u),
    color: null,
    isBot: !!u.bot,
    roles: [],
    avatarUrl: avatarUrl(u, 512),
  });
  const emoji = (e) => {
    const url = e.id ? `https://cdn.discordapp.com/emojis/${e.id}.${e.animated ? "gif" : "png"}` : null;
    return { id: e.id || "", name: e.name, code: e.name, isAnimated: !!e.animated, imageUrl: url };
  };
  const attachment = (a) => ({ id: a.id, url: ctx.asset(a.url), fileName: a.filename, fileSizeBytes: a.size });
  const embed = (e) => ({
    title: e.title || "",
    url: e.url || null,
    timestamp: e.timestamp ? isoLocal(e.timestamp) : null,
    description: e.description || "",
    color: Number.isFinite(e.color) ? `#${e.color.toString(16).padStart(6, "0").toUpperCase()}` : null,
    author: e.author ? { name: e.author.name, url: e.author.url || null, iconUrl: e.author.icon_url || null } : undefined,
    thumbnail: e.thumbnail ? { url: e.thumbnail.proxy_url || e.thumbnail.url, width: e.thumbnail.width, height: e.thumbnail.height } : undefined,
    image: e.image ? { url: e.image.proxy_url || e.image.url, width: e.image.width, height: e.image.height } : undefined,
    video: e.video ? { url: e.video.proxy_url || e.video.url, width: e.video.width, height: e.video.height } : undefined,
    footer: e.footer ? { text: e.footer.text, iconUrl: e.footer.icon_url || null } : undefined,
    images: e.image ? [{ url: e.image.proxy_url || e.image.url, width: e.image.width, height: e.image.height }] : [],
    fields: (e.fields || []).map((f) => ({ name: f.name, value: f.value, isInline: !!f.inline })),
    inlineEmojis: [],
  });
  const sticker = (s) => ({ id: s.id, name: s.name, format: ["", "Png", "Apng", "Lottie", "Gif"][s.format_type] || String(s.format_type), sourceUrl: stickerUrl(s) });
  const doc = {
    guild: { id: "0", name: "Direct Messages", iconUrl: "https://cdn.discordapp.com/embed/avatars/0.png" },
    channel: { id: channel.id, type: channel.isGroup ? "DirectGroupTextChat" : "DirectTextChat", categoryId: null, category: null, name: channel.name, topic: null },
    dateRange: { after: ctx.after ? isoLocal(ctx.after) : null, before: ctx.before ? isoLocal(ctx.before) : null },
    exportedAt: isoLocal(ctx.exportedAt),
    messages: messages.map((m) => {
      const snap = snapshot(m);
      const out = {
        id: m.id,
        type: TYPE_NAMES[m.type] || String(m.type),
        timestamp: isoLocal(m.timestamp),
        timestampEdited: m.edited_timestamp ? isoLocal(m.edited_timestamp) : null,
        callEndedTimestamp: m.call && m.call.ended_timestamp ? isoLocal(m.call.ended_timestamp) : null,
        isPinned: !!m.pinned,
        content: isSystemNotification(m) ? systemText(m) : m.content || "",
        author: user(m.author),
        attachments: (m.attachments || []).map(attachment),
        embeds: (m.embeds || []).map(embed),
        stickers: (m.sticker_items || []).map(sticker),
        reactions: (m.reactions || []).map((r) => ({ emoji: emoji(r.emoji), count: r.count, users: [] })),
        mentions: (m.mentions || []).map(user),
        inlineEmojis: [...String(m.content || "").matchAll(/<(a?):(\w+):(\d+)>/g)].map(([, a, name, id]) => emoji({ id, name, animated: !!a })),
      };
      if (m.message_reference) {
        out.reference = { messageId: m.message_reference.message_id || null, channelId: m.message_reference.channel_id || null, guildId: m.message_reference.guild_id || null };
      }
      if (snap) {
        out.forwardedMessage = {
          content: snap.content || "",
          timestamp: snap.timestamp ? isoLocal(snap.timestamp) : null,
          timestampEdited: snap.edited_timestamp ? isoLocal(snap.edited_timestamp) : null,
          attachments: (snap.attachments || []).map(attachment),
          embeds: (snap.embeds || []).map(embed),
          stickers: (snap.sticker_items || []).map(sticker),
        };
      }
      if (m.poll) {
        out.poll = { question: (m.poll.question && m.poll.question.text) || "", answers: (m.poll.answers || []).map((a) => (a.poll_media && a.poll_media.text) || "") };
      }
      return out;
    }),
    messageCount: messages.length,
  };
  return JSON.stringify(doc, null, 2);
}

// A self-contained web page that reads like a chat.
function toHtml(channel, messages, ctx) {
  const parts = [];
  let previous = null;
  for (const m of messages) {
    const system = isSystemNotification(m);
    const grouped =
      previous && !system && !isSystemNotification(previous) && previous.author.id === m.author.id &&
      !m.referenced_message && !(m.message_reference && m.type === 19) &&
      Date.parse(m.timestamp) - Date.parse(previous.timestamp) < 7 * 60000;
    parts.push(htmlMessage(m, ctx, { grouped, system }));
    previous = m;
  }
  const people = channel.recipients.map((u) => (displayName(u) === fullName(u) ? fullName(u) : `${displayName(u)} (@${fullName(u)})`)).join(", ");
  const range = rangeLines(ctx).join(" · ");
  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escapeHtml(channel.name)}: direct messages</title>
<style>${HTML_CSS}</style>
</head>
<body>
<header class="preamble">
  <h1>${escapeHtml(channel.name)}</h1>
  <p>${channel.isGroup ? "Group conversation" : "Direct messages"} with ${escapeHtml(people || "nobody")}</p>
  ${range ? `<p>${escapeHtml(range)}</p>` : ""}
  <p class="muted">Exported ${escapeHtml(readableDate(ctx.exportedAt))} · ${messages.length.toLocaleString()} message${messages.length === 1 ? "" : "s"}</p>
</header>
<main class="chatlog">
${parts.join("\n")}
</main>
<footer class="postamble">Exported ${messages.length.toLocaleString()} message${messages.length === 1 ? "" : "s"}</footer>
</body>
</html>
`;
}

function htmlMessage(m, ctx, { grouped, system }) {
  const id = escapeHtml(m.id);
  const time = `<time datetime="${escapeHtml(isoLocal(m.timestamp))}" title="${escapeHtml(readableDate(m.timestamp))}">${escapeHtml(grouped ? new Date(m.timestamp).toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" }) : readableDate(m.timestamp))}</time>`;
  if (system) {
    return `<div class="message system" id="m${id}"><span class="system-icon">${m.type === 3 ? "📞" : m.type === 6 ? "📌" : "➜"}</span><div><strong>${escapeHtml(displayName(m.author))}</strong> ${escapeHtml(systemText(m))} ${time}</div></div>`;
  }
  const body = [];
  if (m.referenced_message) {
    const r = m.referenced_message;
    const snippet = (r.content || (r.attachments && r.attachments.length ? "Click to see attachment" : "")).replace(/\s+/g, " ").slice(0, 120);
    body.push(`<a class="reply" href="#m${escapeHtml(r.id)}"><img class="reply-avatar" src="${escapeHtml(avatarUrl(r.author, 32))}" alt=""><strong>${escapeHtml(displayName(r.author))}</strong> ${markdownToHtml(snippet, r, ctx)}</a>`);
  } else if (m.message_reference && m.type === 19) {
    body.push(`<span class="reply muted">Original message was deleted</span>`);
  }
  if (!grouped) {
    body.push(`<div class="header"><span class="author" title="${escapeHtml(fullName(m.author))}">${escapeHtml(displayName(m.author))}</span>${m.author.bot ? '<span class="tag">BOT</span>' : ""} ${time}</div>`);
  }
  if (m.content) body.push(`<div class="content">${markdownToHtml(m.content, m, ctx)}${m.edited_timestamp ? ` <span class="muted small" title="${escapeHtml(readableDate(m.edited_timestamp))}">(edited)</span>` : ""}</div>`);
  if (m.pinned) body.push(`<div class="muted small">📌 Pinned</div>`);
  const snap = snapshot(m);
  if (snap) {
    body.push(`<div class="forwarded"><div class="muted small">↪ Forwarded${snap.timestamp ? ` · originally sent ${escapeHtml(readableDate(snap.timestamp))}` : ""}</div>${snap.content ? `<div class="content">${markdownToHtml(snap.content, snap, ctx)}</div>` : ""}${htmlAttachments(snap.attachments, ctx)}${htmlEmbeds(snap.embeds, snap, ctx)}</div>`);
  }
  if (m.poll) {
    body.push(`<div class="poll"><strong>📊 ${escapeHtml((m.poll.question && m.poll.question.text) || "Poll")}</strong><ul>${(m.poll.answers || []).map((a) => `<li>${escapeHtml((a.poll_media && a.poll_media.text) || "")}</li>`).join("")}</ul></div>`);
  }
  body.push(htmlAttachments(m.attachments, ctx));
  body.push(htmlEmbeds(m.embeds, m, ctx));
  for (const s of m.sticker_items || []) {
    body.push(s.format_type === 3 ? `<div class="sticker muted">[Sticker: ${escapeHtml(s.name)}]</div>` : `<img class="sticker" src="${escapeHtml(stickerUrl(s))}" alt="${escapeHtml(s.name)}" title="${escapeHtml(s.name)}">`);
  }
  if (m.reactions && m.reactions.length) {
    body.push(`<div class="reactions">${m.reactions.map((r) => {
      const e = r.emoji || {};
      const face = e.id
        ? `<img class="emoji" src="${escapeHtml(ctx.asset(`https://cdn.discordapp.com/emojis/${e.id}.${e.animated ? "gif" : "png"}`))}" alt=":${escapeHtml(e.name)}:">`
        : escapeHtml(e.name);
      return `<span class="reaction" title="${escapeHtml(emojiName(e))}">${face} ${r.count}</span>`;
    }).join("")}</div>`);
  }
  const avatar = grouped
    ? `<span class="side-time">${escapeHtml(new Date(m.timestamp).toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" }))}</span>`
    : `<img class="avatar" src="${escapeHtml(avatarUrl(m.author))}" alt="" loading="lazy">`;
  return `<div class="message${grouped ? " grouped" : ""}" id="m${id}"><div class="left">${avatar}</div><div class="body">${body.join("")}</div></div>`;
}

function htmlAttachments(attachments, ctx) {
  return (attachments || []).map((a) => {
    const url = escapeHtml(safeUrl(ctx.asset(a.url)));
    const type = a.content_type || "";
    const name = escapeHtml(a.filename);
    const spoiler = a.filename && a.filename.startsWith("SPOILER_") ? " spoiler-media" : "";
    if (type.startsWith("image/") || /\.(png|jpe?g|gif|webp|avif)$/i.test(a.filename)) {
      return `<a class="attachment${spoiler}" href="${url}"><img src="${url}" alt="${name}" loading="lazy"></a>`;
    }
    if (type.startsWith("video/") || /\.(mp4|webm|mov)$/i.test(a.filename)) {
      return `<div class="attachment${spoiler}"><video controls preload="metadata" src="${url}"></video><div class="small"><a href="${url}">${name}</a></div></div>`;
    }
    if (type.startsWith("audio/") || /\.(mp3|ogg|wav|m4a|flac)$/i.test(a.filename)) {
      return `<div class="attachment file"><div><a href="${url}">${name}</a> <span class="muted small">${escapeHtml(formatBytes(a.size))}</span></div><audio controls preload="metadata" src="${url}"></audio></div>`;
    }
    return `<div class="attachment file">📄 <a href="${url}">${name}</a> <span class="muted small">${escapeHtml(formatBytes(a.size))}</span></div>`;
  }).join("");
}

function htmlEmbeds(embeds, m, ctx) {
  return (embeds || []).map((e) => {
    // Link previews of images and videos are shown as the media itself.
    if ((e.type === "image" || e.type === "gifv") && e.thumbnail) {
      const src = escapeHtml(safeUrl(e.thumbnail.proxy_url || e.thumbnail.url));
      return `<a class="attachment" href="${escapeHtml(safeUrl(e.url))}"><img src="${src}" alt="" loading="lazy"></a>`;
    }
    const color = Number.isFinite(e.color) ? `#${e.color.toString(16).padStart(6, "0")}` : "var(--border)";
    const parts = [];
    if (e.provider && e.provider.name) parts.push(`<div class="small muted">${escapeHtml(e.provider.name)}</div>`);
    if (e.author && e.author.name) parts.push(`<div class="embed-author">${e.author.url ? `<a href="${escapeHtml(safeUrl(e.author.url))}">${escapeHtml(e.author.name)}</a>` : escapeHtml(e.author.name)}</div>`);
    if (e.title) parts.push(`<div class="embed-title">${e.url ? `<a href="${escapeHtml(safeUrl(e.url))}">${markdownToHtml(e.title, m, ctx)}</a>` : markdownToHtml(e.title, m, ctx)}</div>`);
    if (e.description) parts.push(`<div class="embed-description">${markdownToHtml(e.description, m, ctx)}</div>`);
    if (e.fields && e.fields.length) {
      parts.push(`<div class="embed-fields">${e.fields.map((f) => `<div class="embed-field${f.inline ? " inline" : ""}"><div class="embed-field-name">${markdownToHtml(f.name, m, ctx)}</div><div>${markdownToHtml(f.value, m, ctx)}</div></div>`).join("")}</div>`);
    }
    if (e.image && e.image.url) parts.push(`<img class="embed-image" src="${escapeHtml(safeUrl(e.image.proxy_url || e.image.url))}" alt="" loading="lazy">`);
    else if (e.video && e.thumbnail) parts.push(`<a href="${escapeHtml(safeUrl(e.url))}"><img class="embed-image" src="${escapeHtml(safeUrl(e.thumbnail.proxy_url || e.thumbnail.url))}" alt="" loading="lazy"></a>`);
    if (e.footer && e.footer.text) parts.push(`<div class="small muted">${escapeHtml(e.footer.text)}</div>`);
    const thumb = e.thumbnail && !e.video && !(e.image && e.image.url)
      ? `<img class="embed-thumbnail" src="${escapeHtml(safeUrl(e.thumbnail.proxy_url || e.thumbnail.url))}" alt="" loading="lazy">`
      : "";
    return parts.length || thumb ? `<div class="embed" style="border-left-color:${escapeHtml(color)}"><div>${parts.join("")}</div>${thumb}</div>` : "";
  }).join("");
}

const HTML_CSS = `
:root { --bg: #ffffff; --text: #23262b; --muted: #6a7079; --border: #d9dce1; --soft: #f2f3f5; --mention: #e6e9fd; --link: #0b62c9; color-scheme: light dark; }
@media (prefers-color-scheme: dark) { :root { --bg: #1e1f22; --text: #e3e5e8; --muted: #9a9ea6; --border: #3a3c42; --soft: #2a2c30; --mention: #3a3f6b; --link: #6ab0ff; } }
* { box-sizing: border-box; }
body { margin: 0; background: var(--bg); color: var(--text); font: 15px/1.45 system-ui, -apple-system, "Segoe UI", Roboto, sans-serif; }
a { color: var(--link); }
.preamble { padding: 20px 24px; border-bottom: 1px solid var(--border); }
.preamble h1 { margin: 0 0 4px; font-size: 1.4rem; }
.preamble p { margin: 2px 0; }
.muted { color: var(--muted); }
.small { font-size: 0.82rem; }
.chatlog { padding: 12px 0 24px; }
.message { display: flex; gap: 14px; padding: 2px 24px; margin-top: 14px; }
.message.grouped { margin-top: 0; }
.message:hover { background: var(--soft); }
.message:target { background: var(--mention); }
.left { width: 40px; flex: none; }
.avatar { width: 40px; height: 40px; border-radius: 50%; }
.side-time { display: none; font-size: 0.7rem; color: var(--muted); padding-top: 3px; }
.message.grouped:hover .side-time { display: block; }
.body { min-width: 0; flex: 1; }
.header { display: flex; align-items: baseline; gap: 8px; }
.author { font-weight: 600; }
.header time { font-size: 0.78rem; color: var(--muted); }
.tag { font-size: 0.65rem; background: #5865f2; color: #fff; border-radius: 3px; padding: 0 4px; font-weight: 600; }
.content { white-space: normal; overflow-wrap: anywhere; }
.content blockquote, .embed blockquote { margin: 2px 0; padding-left: 10px; border-left: 4px solid var(--border); }
code { font-family: ui-monospace, Menlo, Consolas, monospace; font-size: 0.85em; background: var(--soft); padding: 1px 4px; border-radius: 4px; }
.code-block { font-family: ui-monospace, Menlo, Consolas, monospace; font-size: 0.85em; background: var(--soft); border: 1px solid var(--border); padding: 8px 10px; border-radius: 6px; white-space: pre-wrap; margin: 4px 0; }
.spoiler { background: var(--muted); color: transparent; border-radius: 3px; cursor: pointer; }
.spoiler:hover, .spoiler:active { background: var(--soft); color: inherit; }
.spoiler-media img, .spoiler-media video { filter: blur(30px); }
.spoiler-media:hover img, .spoiler-media:hover video { filter: none; }
.mention { background: var(--mention); border-radius: 3px; padding: 0 2px; font-weight: 500; }
.emoji { width: 1.35em; height: 1.35em; vertical-align: -0.3em; object-fit: contain; }
.h1 { display: block; font-size: 1.4em; font-weight: 700; margin: 6px 0 2px; }
.h2 { display: block; font-size: 1.2em; font-weight: 700; margin: 6px 0 2px; }
.h3 { display: block; font-size: 1.05em; font-weight: 700; margin: 6px 0 2px; }
.subtext { display: block; font-size: 0.8em; color: var(--muted); }
.reply { display: flex; align-items: center; gap: 6px; font-size: 0.84rem; color: var(--muted); text-decoration: none; margin-bottom: 2px; overflow: hidden; white-space: nowrap; text-overflow: ellipsis; }
.reply-avatar { width: 16px; height: 16px; border-radius: 50%; }
.attachment { display: block; margin: 6px 0; max-width: 420px; }
.attachment img, .attachment video { max-width: 100%; max-height: 350px; border-radius: 6px; display: block; }
.attachment.file { background: var(--soft); border: 1px solid var(--border); border-radius: 6px; padding: 10px 12px; }
.attachment audio { width: 100%; margin-top: 6px; }
.embed { display: flex; gap: 12px; max-width: 520px; margin: 6px 0; padding: 8px 12px; background: var(--soft); border: 1px solid var(--border); border-left: 4px solid; border-radius: 4px; }
.embed-author { font-weight: 600; font-size: 0.88rem; }
.embed-title { font-weight: 700; }
.embed-description { font-size: 0.92rem; }
.embed-fields { display: flex; flex-wrap: wrap; gap: 6px 16px; margin-top: 6px; font-size: 0.9rem; }
.embed-field { flex: 1 1 100%; }
.embed-field.inline { flex: 1 1 30%; }
.embed-field-name { font-weight: 600; }
.embed-image { max-width: 100%; max-height: 300px; border-radius: 4px; margin-top: 8px; display: block; }
.embed-thumbnail { width: 80px; height: 80px; object-fit: cover; border-radius: 4px; flex: none; }
.forwarded { border-left: 3px solid var(--border); padding-left: 10px; margin: 4px 0; }
.poll { background: var(--soft); border: 1px solid var(--border); border-radius: 6px; padding: 8px 12px; margin: 6px 0; max-width: 420px; }
.poll ul { margin: 4px 0 0; padding-left: 20px; }
.sticker { width: 160px; height: 160px; margin: 4px 0; display: block; }
.reactions { display: flex; flex-wrap: wrap; gap: 4px; margin-top: 4px; }
.reaction { background: var(--soft); border: 1px solid var(--border); border-radius: 8px; padding: 1px 7px; font-size: 0.85rem; }
.system { align-items: center; color: var(--muted); }
.system .system-icon { width: 40px; text-align: center; flex: none; }
.system time { font-size: 0.78rem; margin-left: 6px; }
.postamble { padding: 16px 24px; border-top: 1px solid var(--border); color: var(--muted); }
`;
