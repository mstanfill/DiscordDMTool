// Discord API client for exporting direct messages.
//
// Request handling, rate limits and message paging are ported from
// DiscordChatExporter (MIT, Copyright (c) 2017-2026 Oleksii Holub):
// https://github.com/Tyrrrz/DiscordChatExporter
//
// No DOM code here, so it also runs in Node for tests.

export const API = "https://discord.com/api/v10/";
const DISCORD_EPOCH = 1420070400000n;

// ── snowflakes ───────────────────────────────────────────────────────────────

export function snowflakeToDate(id) {
  return new Date(Number((BigInt(id) >> 22n) + DISCORD_EPOCH));
}

export function dateToSnowflake(date) {
  const ms = BigInt(Math.max(0, date.getTime())) - DISCORD_EPOCH;
  return String((ms > 0n ? ms : 0n) << 22n);
}

export const compareIds = (a, b) => {
  const x = BigInt(a);
  const y = BigInt(b);
  return x < y ? -1 : x > y ? 1 : 0;
};

// ── errors and waiting ───────────────────────────────────────────────────────

export class DiscordError extends Error {
  constructor(message, { status, fatal = false } = {}) {
    super(message);
    this.name = "DiscordError";
    this.status = status;
    this.fatal = fatal; // stop everything, not just this conversation
  }
}

export const isAbort = (e) => e && e.name === "AbortError";

const abortError = () => new DOMException("Stopped", "AbortError");

export function sleep(ms, signal) {
  return new Promise((resolve, reject) => {
    if (signal && signal.aborted) return reject(abortError());
    const onAbort = () => {
      clearTimeout(timer);
      reject(abortError());
    };
    const timer = setTimeout(() => {
      if (signal) signal.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    if (signal) signal.addEventListener("abort", onAbort, { once: true });
  });
}

// ── client ───────────────────────────────────────────────────────────────────

export class DiscordClient {
  constructor(token, { fetchFn, sleepFn, log } = {}) {
    this.token = (token || "").trim().replace(/^"|"$/g, "");
    this.fetch = fetchFn || ((...args) => fetch(...args));
    this.sleep = sleepFn || sleep;
    this.log = log || (() => {});
  }

  async request(path, params = {}, { signal, retries = 8 } = {}) {
    const url = new URL(path, API);
    for (const [k, v] of Object.entries(params)) {
      if (v !== undefined && v !== null && v !== "") url.searchParams.set(k, String(v));
    }
    let failures = 0;
    for (;;) {
      if (signal && signal.aborted) throw abortError();
      let r;
      try {
        r = await this.fetch(url.toString(), { headers: { Authorization: this.token }, signal });
      } catch (e) {
        if (isAbort(e)) throw e;
        failures += 1;
        if (failures >= retries) throw new DiscordError("Lost the connection to Discord. Check your internet connection and try again.");
        const wait = Math.min(2 ** failures, 60);
        this.log(`Connection problem; retrying in ${wait}s…`);
        await this.sleep(wait * 1000, signal);
        continue;
      }

      // Hard rate limit: wait as long as Discord says, then try again.
      if (r.status === 429) {
        const body = await readJson(r);
        const header = Number(r.headers.get("retry-after"));
        const wait = Math.min(Math.max(Number(body.retry_after) || header || 5, 0.5), 300);
        this.log(`Discord asked us to slow down; waiting ${Math.ceil(wait)}s…`);
        await this.sleep(wait * 1000 + 250, signal);
        continue;
      }
      if (r.status >= 500) {
        failures += 1;
        if (failures >= retries) throw new DiscordError(`Discord is having trouble (error ${r.status}). Try again later.`, { status: r.status });
        const wait = Math.min(2 ** failures, 60);
        this.log(`Discord server error ${r.status}; retrying in ${wait}s…`);
        await this.sleep(wait * 1000, signal);
        continue;
      }

      // Advisory rate limit, as in DiscordChatExporter: if that was the last
      // request in this window, wait for the window to reset (plus 1s, capped
      // at 60s) so the next request doesn't get refused.
      const remaining = Number(r.headers.get("x-ratelimit-remaining"));
      const resetAfter = Number(r.headers.get("x-ratelimit-reset-after"));
      const waitAfter = r.headers.get("x-ratelimit-remaining") !== null && remaining <= 0 && Number.isFinite(resetAfter)
        ? Math.min(Math.max(resetAfter + 1, 0), 60)
        : 0;

      if (r.status === 401) {
        throw new DiscordError("Discord didn't accept the login. Connect again (log in to Discord in your browser first).", { status: 401, fatal: true });
      }
      if (!r.ok) {
        const body = await readJson(r);
        if (waitAfter) await this.sleep(waitAfter * 1000, signal);
        if (r.status === 403) throw new DiscordError("You don't have access to this conversation any more.", { status: 403 });
        if (r.status === 404) throw new DiscordError("Discord couldn't find this conversation.", { status: 404 });
        throw new DiscordError(`Discord refused the request (${r.status}${body.message ? `: ${body.message}` : ""}).`, { status: r.status });
      }
      const data = await readJson(r);
      if (waitAfter) await this.sleep(waitAfter * 1000, signal);
      return data;
    }
  }

  getCurrentUser(opts) {
    return this.request("users/@me", {}, opts);
  }

  // Direct messages and group DMs, most recently active first.
  async getDirectMessageChannels(opts) {
    const channels = await this.request("users/@me/channels", {}, opts);
    return channels
      .filter((c) => c.type === 1 || c.type === 3)
      .map(normaliseChannel)
      .sort((a, b) => compareIds(b.lastMessageId || "0", a.lastMessageId || "0"));
  }

  // Messages in a channel, oldest first, optionally between two dates. Ported
  // from DiscordChatExporter's GetMessagesAsync: find the newest message in
  // range first (the "omega"), then page forward from `after` until it.
  async *getMessages(channelId, { after, before, signal, onProgress } = {}) {
    const afterId = after ? dateToSnowflake(after) : "0";
    const beforeId = before ? dateToSnowflake(before) : undefined;

    const last = await this.request(`channels/${channelId}/messages`, { limit: 1, before: beforeId }, { signal });
    const omega = last[0];
    if (!omega || (after && new Date(omega.timestamp) < after)) return;

    let alpha = null;
    let boundary = afterId;
    for (;;) {
      const page = await this.request(`channels/${channelId}/messages`, { limit: 100, after: boundary }, { signal });
      // Pages come newest first; put them in time order.
      const messages = [...page].sort((a, b) => compareIds(a.id, b.id));
      if (!messages.length) return;
      for (const m of messages) {
        if (compareIds(m.id, omega.id) > 0) return;
        alpha = alpha || m;
        if (onProgress) {
          const total = Date.parse(omega.timestamp) - Date.parse(alpha.timestamp);
          const done = Date.parse(m.timestamp) - Date.parse(alpha.timestamp);
          onProgress(total > 0 ? done / total : 1);
        }
        yield m;
      }
      boundary = messages[messages.length - 1].id;
      if (boundary === omega.id) return; // reached the newest message in range
    }
  }
}

async function readJson(r) {
  try {
    return await r.json();
  } catch {
    return {};
  }
}

// ── users and channels ───────────────────────────────────────────────────────

export function displayName(user) {
  if (!user) return "Unknown user";
  return user.global_name || user.username || "Unknown user";
}

// The user's unique name, as DiscordChatExporter's FullName: the username, or
// name#1234 for accounts that still have a discriminator.
export function fullName(user) {
  if (!user) return "Unknown user";
  const d = user.discriminator && user.discriminator !== "0" ? user.discriminator.padStart(4, "0") : null;
  return d ? `${user.username}#${d}` : user.username;
}

export function avatarUrl(user, size = 64) {
  if (user && user.avatar) {
    const ext = user.avatar.startsWith("a_") ? "gif" : "png";
    return `https://cdn.discordapp.com/avatars/${user.id}/${user.avatar}.${ext}?size=${size}`;
  }
  const d = user && user.discriminator && user.discriminator !== "0" ? Number(user.discriminator) : null;
  const index = d !== null ? d % 5 : user && user.id ? Number((BigInt(user.id) >> 22n) % 6n) : 0;
  return `https://cdn.discordapp.com/embed/avatars/${index}.png`;
}

export function normaliseChannel(c) {
  const recipients = c.recipients || [];
  const name = c.name || recipients.map(displayName).join(", ") || "Empty group";
  return {
    id: c.id,
    type: c.type,
    isGroup: c.type === 3,
    name,
    recipients,
    lastMessageId: c.last_message_id || null,
    lastActivity: c.last_message_id ? snowflakeToDate(c.last_message_id) : null,
  };
}
