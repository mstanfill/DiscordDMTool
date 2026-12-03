// Run with: node --test tests/
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

import {
  DiscordClient, avatarUrl, dateToSnowflake, fullName, normaliseChannel, snowflakeToDate,
} from "../extension/js/discord.js";
import { exportConversation, markdownToHtml, plainText, systemText } from "../extension/js/export.js";
import { runExport } from "../extension/js/run.js";
import { ZipWriter, crc32 } from "../extension/js/zip.js";

// ── fake Discord ─────────────────────────────────────────────────────────────

const alice = { id: "111111111111111111", username: "alice", global_name: "Alice <b>", discriminator: "0", avatar: "abc" };
const bob = { id: "222222222222222222", username: "bob", global_name: null, discriminator: "0", avatar: null };
const START = Date.UTC(2024, 0, 1);

function makeMessages(n) {
  const out = [];
  for (let i = 0; i < n; i++) {
    const t = new Date(START + i * 3600000);
    out.push({
      id: dateToSnowflake(t).replace(/\d{3}$/, String(100 + (i % 900))),
      type: 0,
      content: `message ${i}`,
      author: i % 2 ? bob : alice,
      timestamp: t.toISOString(),
      edited_timestamp: null,
      attachments: i === 3 ? [{ id: "9", filename: "photo one.png", size: 2048, url: "https://cdn.discordapp.com/attachments/1/9/photo%20one.png?ex=1", content_type: "image/png" }] : [],
      embeds: [],
      mentions: [],
      reactions: i === 4 ? [{ emoji: { id: null, name: "👍" }, count: 2 }] : [],
      pinned: false,
    });
  }
  return out;
}

const json = (status, body, headers = {}) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json", ...headers } });

function fakeDiscord(messages, { failFirst = [], channels } = {}) {
  const calls = [];
  const fails = [...failFirst];
  const byId = (a, b) => (BigInt(a.id) < BigInt(b.id) ? -1 : 1);
  const sorted = [...messages].sort(byId);
  const fetchFn = async (url, init = {}) => {
    const u = new URL(url);
    const path = u.pathname.replace("/api/v10/", "");
    calls.push({ path, params: Object.fromEntries(u.searchParams), auth: init.headers && init.headers.Authorization });
    if (fails.length) {
      const f = fails.shift();
      if (f === "network") throw new TypeError("Failed to fetch");
      return json(f.status, f.body || {}, f.headers);
    }
    if (init.headers.Authorization !== "good-token") return json(401, { message: "401: Unauthorized" });
    if (path === "users/@me") return json(200, alice);
    if (path === "users/@me/channels") return json(200, channels || []);
    const m = /^channels\/(\d+)\/messages$/.exec(path);
    if (m) {
      if (m[1] === "403") return json(403, { message: "Missing Access" });
      const limit = Number(u.searchParams.get("limit"));
      const after = u.searchParams.get("after");
      const before = u.searchParams.get("before");
      let page;
      if (after !== null) page = sorted.filter((x) => BigInt(x.id) > BigInt(after)).slice(0, limit);
      else page = sorted.filter((x) => !before || BigInt(x.id) < BigInt(before)).slice(-limit);
      // Discord returns newest first.
      return json(200, [...page].reverse(), { "x-ratelimit-remaining": "3", "x-ratelimit-reset-after": "1.5" });
    }
    return json(404, { message: "Unknown" });
  };
  return { fetchFn, calls };
}

const quiet = { sleepFn: async () => {}, log: () => {} };

// ── tests ────────────────────────────────────────────────────────────────────

test("snowflakes and dates", () => {
  assert.equal(snowflakeToDate("175928847299117063").toISOString(), "2016-04-30T11:18:25.796Z");
  const d = new Date("2024-03-15T12:00:00Z");
  assert.equal(snowflakeToDate(dateToSnowflake(d)).getTime(), d.getTime());
  assert.equal(dateToSnowflake(new Date(0)), "0");
});

test("names and avatars", () => {
  assert.equal(fullName({ username: "old", discriminator: "42" }), "old#0042");
  assert.equal(fullName(bob), "bob");
  assert.equal(avatarUrl(alice), "https://cdn.discordapp.com/avatars/111111111111111111/abc.png?size=64");
  assert.match(avatarUrl(bob), /embed\/avatars\/[0-5]\.png$/);
  const group = normaliseChannel({ id: "5", type: 3, recipients: [alice, bob], last_message_id: "175928847299117063" });
  assert.equal(group.name, "Alice <b>, bob");
  assert.equal(group.isGroup, true);
});

test("all messages are read oldest first, across pages", async () => {
  const msgs = makeMessages(250);
  const { fetchFn, calls } = fakeDiscord(msgs);
  const client = new DiscordClient(" good-token ", { fetchFn, ...quiet });
  const got = [];
  const fractions = [];
  for await (const m of client.getMessages("1", { onProgress: (f) => fractions.push(f) })) got.push(m);
  assert.deepEqual(got.map((m) => m.content), msgs.map((m) => m.content));
  assert.equal(calls.filter((c) => c.params.limit === "100").length, 3);
  assert.equal(fractions.at(-1), 1);
  assert.equal(calls[0].auth, "good-token", "token is trimmed and sent without a prefix");
});

test("a date range keeps only messages inside it", async () => {
  const msgs = makeMessages(100);
  const { fetchFn } = fakeDiscord(msgs);
  const client = new DiscordClient("good-token", { fetchFn, ...quiet });
  const after = new Date(START + 10 * 3600000);
  const before = new Date(START + 20 * 3600000);
  const got = [];
  for await (const m of client.getMessages("1", { after, before })) got.push(m);
  assert.deepEqual(got.map((m) => m.content), msgs.slice(10, 20).map((m) => m.content));
  const none = [];
  for await (const m of client.getMessages("1", { after: new Date(START + 1000 * 3600000) })) none.push(m);
  assert.equal(none.length, 0);
});

test("rate limits, server errors and dropped connections are waited out", async () => {
  const waits = [];
  const { fetchFn } = fakeDiscord(makeMessages(5), {
    failFirst: [{ status: 429, body: { retry_after: 2.5 } }, { status: 502 }, "network"],
  });
  const client = new DiscordClient("good-token", { fetchFn, sleepFn: async (ms) => waits.push(ms), log: () => {} });
  const me = await client.getCurrentUser();
  assert.equal(me.username, "alice");
  assert.deepEqual(waits, [2750, 2000, 4000]);
});

test("advisory rate limit: waits when the window is used up", async () => {
  const waits = [];
  const fetchFn = async () => json(200, alice, { "x-ratelimit-remaining": "0", "x-ratelimit-reset-after": "2.25" });
  await new DiscordClient("t", { fetchFn, sleepFn: async (ms) => waits.push(ms) }).getCurrentUser();
  assert.deepEqual(waits, [3250]);
});

test("a bad login stops everything; a forbidden conversation is skipped", async () => {
  const { fetchFn } = fakeDiscord(makeMessages(3));
  await assert.rejects(new DiscordClient("bad", { fetchFn, ...quiet }).getCurrentUser(), (e) => e.fatal && e.status === 401);
  const client = new DiscordClient("good-token", { fetchFn, ...quiet });
  const channels = [normaliseChannel({ id: "403", type: 1, recipients: [bob] }), normaliseChannel({ id: "1", type: 1, recipients: [bob] })];
  const { results, download } = await runExport(client, channels, { format: "txt" });
  assert.match(results[0].error, /access/);
  assert.equal(results[1].count, 3);
  assert.match(download.filename, /\.txt$/, "one file, not a zip");
});

test("plain text and CSV match DiscordChatExporter's layout", () => {
  const channel = normaliseChannel({ id: "1", type: 1, recipients: [bob] });
  const msgs = makeMessages(5);
  msgs[1].content = 'hi <@111111111111111111>, see <:wave:123> "quoted"\nline 2';
  msgs[1].mentions = [alice];
  msgs[1].pinned = true;
  const txt = exportConversation(channel, msgs, { format: "txt" });
  assert.match(txt, /^={62}\nGuild: Direct Messages\nChannel: bob\n={62}\n/);
  assert.match(txt, /\] bob \(pinned\)\nhi @Alice <b>, see :wave: "quoted"\nline 2\n/);
  assert.match(txt, /\{Attachments\}\nhttps:\/\/cdn\.discordapp\.com\/attachments/);
  assert.match(txt, /\{Reactions\}\n👍 \(2\)/);
  assert.match(txt, /Exported 5 message\(s\)\n={62}\n$/);

  const csv = exportConversation(channel, msgs, { format: "csv" });
  const lines = csv.slice(1).split("\r\n");
  assert.equal(lines[0], "AuthorID,Author,Date,Content,Attachments,Reactions");
  assert.ok(csv.includes('"hi @Alice <b>, see :wave: ""quoted""\nline 2"'));
  assert.ok(csv.includes('"👍 (2)"'));
  assert.match(lines[1], /^"111111111111111111","alice","2024-01-01T\d\d:\d\d:00\.000[+-]\d\d:\d\d",/);
});

test("JSON matches DiscordChatExporter's shape", () => {
  const channel = normaliseChannel({ id: "1", type: 1, recipients: [bob] });
  const msgs = makeMessages(5);
  msgs[2] = { ...msgs[2], type: 3, call: { ended_timestamp: new Date(START + 2 * 3600000 + 5 * 60000).toISOString() } };
  const doc = JSON.parse(exportConversation(channel, msgs, { format: "json", exportedAt: new Date(START) }));
  assert.equal(doc.guild.name, "Direct Messages");
  assert.equal(doc.channel.type, "DirectTextChat");
  assert.equal(doc.messageCount, 5);
  assert.equal(doc.messages[2].type, "Call");
  assert.equal(doc.messages[2].content, "Started a call that lasted 5 minutes.");
  assert.deepEqual(doc.messages[3].attachments[0], { id: "9", url: msgs[3].attachments[0].url, fileName: "photo one.png", fileSizeBytes: 2048 });
  assert.equal(doc.messages[0].author.nickname, "Alice <b>");
});

test("system messages read like DiscordChatExporter's", () => {
  assert.equal(systemText({ type: 1, author: alice, mentions: [bob] }), "Added bob to the group.");
  assert.equal(systemText({ type: 2, author: bob, mentions: [bob] }), "Left the group.");
  assert.equal(systemText({ type: 2, author: alice, mentions: [bob] }), "Removed bob from the group.");
  assert.equal(systemText({ type: 6, author: alice }), "Pinned a message.");
});

test("HTML: markdown is rendered and message text can't inject markup", () => {
  const m = { mentions: [alice] };
  const html = markdownToHtml("**bold** *it* __u__ ~~s~~ ||spoil|| `co<de>` <@111111111111111111> https://ex.com/a_b_c [x](https://ex.com) <script>alert(1)</script> <img src=x onerror=alert(1)>", m);
  assert.ok(html.includes("<strong>bold</strong>"));
  assert.ok(html.includes("<em>it</em>"));
  assert.ok(html.includes("<u>u</u>"));
  assert.ok(html.includes("<s>s</s>"));
  assert.ok(html.includes('<span class="spoiler">spoil</span>'));
  assert.ok(html.includes("<code>co&lt;de&gt;</code>"));
  assert.ok(html.includes('<span class="mention">@Alice &lt;b&gt;</span>'));
  assert.ok(html.includes('<a href="https://ex.com/a_b_c">https://ex.com/a_b_c</a>'), "underscores in links stay");
  assert.ok(html.includes('<a href="https://ex.com">x</a>'));
  assert.ok(!html.includes("<script>") && !html.includes("<img src=x"));
  assert.equal(markdownToHtml("> quote\nafter\n\n# Title\ntext", {}), "<blockquote>quote</blockquote>after<br><span class=\"h1\">Title</span>text");
  assert.equal(markdownToHtml("```js\nlet a = '<b>';\n```", {}), '<pre class="code-block">let a = &#39;&lt;b&gt;&#39;;</pre>');
  assert.equal(markdownToHtml("[bad](javascript:alert(1))", {}), "[bad](javascript:alert(1))");

  const channel = normaliseChannel({ id: "1", type: 1, recipients: [{ ...bob, global_name: "<script>x</script>" }] });
  const page = exportConversation(channel, makeMessages(6), { format: "html" });
  assert.ok(!page.includes("<script>x"));
  assert.ok(page.includes("&lt;script&gt;x&lt;/script&gt;"));
  assert.ok(page.includes('<img src="https://cdn.discordapp.com/attachments/1/9/photo%20one.png?ex=1"'));
  assert.equal((page.match(/class="message( grouped)?"/g) || []).length, 6);
});

test("plain text formatting of tokens", () => {
  assert.equal(plainText("<@!1> <#2> <@&3> <a:dance:4>", { mentions: [{ id: "1", username: "x", global_name: "X" }] }), "@X #channel @role :dance:");
});

test("ZIP files open in standard tools", () => {
  const zip = new ZipWriter();
  zip.add("a.txt", "hello ✓");
  zip.add("folder/b.bin", new Uint8Array([0, 1, 2, 255]));
  assert.equal(zip.add("a.txt", "again"), "a (2).txt");
  const bytes = Buffer.concat(zip.finish().map((p) => Buffer.from(p)));
  const dir = mkdtempSync(join(tmpdir(), "zip-"));
  writeFileSync(join(dir, "t.zip"), bytes);
  const out = execFileSync("python3", ["-c", "import zipfile,sys; z=zipfile.ZipFile(sys.argv[1]); assert z.testzip() is None; print('|'.join(z.namelist())); print(z.read('a.txt').decode())", join(dir, "t.zip")]).toString();
  assert.equal(out, "a.txt|folder/b.bin|a (2).txt\nhello ✓\n");
  assert.equal(crc32(new TextEncoder().encode("123456789")), 0xcbf43926);
});

test("several conversations with files become one ZIP that links to the saved files", async () => {
  const msgs = makeMessages(6);
  const { fetchFn } = fakeDiscord(msgs);
  const client = new DiscordClient("good-token", { fetchFn, ...quiet });
  const channels = [normaliseChannel({ id: "1", type: 1, recipients: [bob] }), normaliseChannel({ id: "2", type: 3, recipients: [alice, bob], name: "Pals/Crew" })];
  const fetched = [];
  const { results, download } = await runExport(client, channels, {
    format: "html", withFiles: true,
    fetchFile: async (url) => (fetched.push(url), new Uint8Array([137, 80, 78, 71])),
  });
  assert.deepEqual(results.map((r) => [r.count, r.files]), [[6, 1], [6, 1]]);
  assert.equal(fetched.length, 2);
  assert.match(download.filename, /^Discord DMs \d{4}-\d\d-\d\d\.zip$/);
  const dir = mkdtempSync(join(tmpdir(), "zip-"));
  const file = join(dir, "e.zip");
  writeFileSync(file, Buffer.concat(download.parts.map((p) => Buffer.from(p))));
  const names = execFileSync("python3", ["-c", "import zipfile,sys; z=zipfile.ZipFile(sys.argv[1]); print('\\n'.join(z.namelist())); h=z.read(z.namelist()[0]).decode(); print('LINK' if 'src=\"Direct%20Messages%20-%20bob%20%5B1%5D_Files/9-photo%20one.png\"' in h else 'NOLINK')", file]).toString().trim().split("\n");
  assert.deepEqual(names, [
    "Direct Messages - bob [1].html",
    "Direct Messages - bob [1]_Files/9-photo one.png",
    "Direct Messages - Pals_Crew [2].html",
    "Direct Messages - Pals_Crew [2]_Files/9-photo one.png",
    "LINK",
  ]);
});

test("stopping keeps the conversations already finished", async () => {
  const { fetchFn } = fakeDiscord(makeMessages(150));
  const client = new DiscordClient("good-token", { fetchFn, ...quiet });
  const channels = ["1", "2", "3"].map((id) => normaliseChannel({ id, type: 1, recipients: [bob] }));
  const ac = new AbortController();
  const { results, stopped, download } = await runExport(client, channels, {
    format: "json", signal: ac.signal,
    onProgress: ({ index, fraction }) => index === 1 && fraction > 0.3 && ac.abort(),
  });
  assert.equal(stopped, true);
  assert.equal(results.length, 1);
  assert.match(download.filename, /\[1\]\.json$/);
});
