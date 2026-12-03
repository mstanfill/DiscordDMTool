# DM Exporter for Discord

A browser extension that saves your Discord direct messages (one-on-one and group DMs) as files you can keep: a chat-style web page, plain text, a spreadsheet (CSV) or JSON. It's a point-and-click, in-browser take on [DiscordChatExporter](https://github.com/Tyrrrz/DiscordChatExporter), whose export code it's based on.

- **Nothing to install** apart from the extension itself, and no command line.
- **Everything stays on your computer.** The extension talks only to Discord. Your login and messages go nowhere else.
- **Read-only.** It never sends, edits or deletes anything.

> **Unofficial.** This tool is not made by, endorsed by or affiliated with Discord.

---

## ⚠️ Read this first

Discord's Terms of Service don't allow automated tools that use a personal account. Exporting your own messages this way is widespread (DiscordChatExporter has done it for years), and this extension reads slowly and only reads. Still, **Discord could restrict or close an account that uses it. Use it at your own risk.**

---

## Install

### Chrome, Edge, Brave and other Chromium browsers

1. Download **`dm-exporter-extension.zip`** from the [latest release](https://github.com/mstanfill/DiscordDMTool/releases/latest) and unzip it. You'll get a folder.
2. In the address bar, open `chrome://extensions` (in Edge: `edge://extensions`).
3. Turn on **Developer mode** (a switch at the top right, or bottom left in Edge).
4. Click **Load unpacked** and choose the unzipped folder. Pick the folder that has `manifest.json` directly inside it. If you downloaded the whole repository instead (the green **Code → Download ZIP** button), that's the **`extension`** folder inside `DiscordDMTool-main`. Choosing `DiscordDMTool-main` itself gives "Manifest file is missing or unreadable".
5. The DM Exporter page opens. Later, open it from the extensions (puzzle piece) button in the toolbar. Pin it there for quick access.

Keep the folder where it is: the browser loads the extension from it.

### Firefox

Firefox only installs extensions permanently after Mozilla has signed them. To try it before that:

1. Unzip the download.
2. Open `about:debugging#/runtime/this-firefox` and click **Load Temporary Add-on…**.
3. Choose `manifest.json` in the unzipped folder (in the `extension` folder, if you downloaded the whole repository).

It stays until you close Firefox. When you first click Connect, Firefox asks to allow access to discord.com: allow it.

---

## Use

1. **Log in to Discord** in a normal browser tab at [discord.com/app](https://discord.com/app), if you aren't already.
2. Open DM Exporter, tick **I understand**, then click **Connect to Discord**. It reloads your Discord tab to pick up your login (or opens a Discord tab if none is open).
3. **Tick the conversations** to save. Use the search box to find people.
4. **Choose a file type**, and optionally a date range.
   - **Web page (HTML)**: looks like a chat, with pictures, reactions and replies. Opens in any browser.
   - **Plain text**: simple and searchable.
   - **Spreadsheet (CSV)**: one row per message.
   - **JSON**: everything, for programs. Uses DiscordChatExporter's layout, so tools that read its exports can read these.
5. Tick **Also save photos, videos and files** if you're keeping the export: Discord's links to attachments stop working after about a day.
6. Click **Export**. The file appears in your Downloads folder. Several conversations, or any saved files, come as one ZIP: double-click to unzip it.

Keep the tab open while it works. Long conversations take a while, because Discord limits how quickly messages can be read. If you stop partway, you can still download the conversations that already finished.

**Your login:** the extension keeps it in memory only until you close the browser. **Disconnect** forgets it straight away.

**Connect doesn't work?** Under **Connect with a token instead** you can paste your account token. Never give your token to anyone else: it's as powerful as your password.

---

## What's in an export

One file per conversation, named like `Direct Messages - Alice [123456789].html`, where the number is the conversation's ID. With files saved, each conversation also gets a `…_Files` folder, and the export links to the copies there.

| | HTML | Text | CSV | JSON |
|---|---|---|---|---|
| Messages, dates, authors | ✓ | ✓ | ✓ | ✓ |
| Formatting (bold, quotes, code, spoilers) | shown | as typed | as typed | as typed |
| Replies, forwards, polls | ✓ | forwards, polls | | ✓ |
| Attachments | shown | links | links | ✓ |
| Link previews (embeds) | shown | ✓ | | ✓ |
| Reactions | ✓ (counts) | ✓ | ✓ | ✓ (counts, not who) |
| Calls, pins, people joining or leaving | ✓ | ✓ | ✓ | ✓ |

Times are in your computer's time zone. Messages are oldest first.

---

## Privacy

- The extension has access to `discord.com`, `cdn.discordapp.com` and `media.discordapp.net` (where attachments are stored), and to nothing else.
- To pick up your login, it briefly watches the requests your Discord tab makes to Discord, and stops as soon as it has the login.
- Nothing is collected, tracked or sent anywhere else. The code is all here to check.

---

## For developers

Plain JavaScript (ES modules) with no build step and no dependencies.

```
extension/
  manifest.json      Manifest V3 (Chrome, and Firefox 128+)
  background.js      opens the page from the toolbar button
  app.html, app.css  the export page
  js/app.js          page logic: connecting, the conversation list, progress
  js/discord.js      Discord API client: rate limits, paging (ported from DiscordChatExporter)
  js/export.js       HTML, text, CSV and JSON writers
  js/run.js          exports a list of conversations into one download
  js/zip.js          minimal ZIP writer
tests/               node --test tests/*.test.mjs
```

Run the tests with `node --test tests/*.test.mjs` (Node 20 or later; the ZIP tests also use `python3`). To try changes, load the `extension` folder unpacked as above, and click the reload icon on the extension's card after editing.

**Releasing:** push a tag such as `v1.0.0`. The workflow in `.github/workflows/release.yml` runs the tests and attaches `dm-exporter-extension.zip` to a GitHub release. Every push also builds the ZIP as a downloadable workflow artifact. Publishing to the Chrome Web Store or Firefox Add-ons would make installing one click. Expect the stores to review the use of a personal account login carefully.

## License

MIT; see [LICENSE](LICENSE). Includes code ported from [DiscordChatExporter](https://github.com/Tyrrrz/DiscordChatExporter) by Oleksii Holub (MIT); see [THIRD_PARTY_NOTICES.txt](THIRD_PARTY_NOTICES.txt).
