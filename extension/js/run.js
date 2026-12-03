// Exports a list of conversations into one download (a single file, or a ZIP
// when there is more than one file).

import { isAbort } from "./discord.js";
import { FORMATS, assetsToDownload, exportBaseName, exportConversation, safeFileName } from "./export.js";
import { ZipWriter } from "./zip.js";

const pad = (n) => String(n).padStart(2, "0");

async function fetchFileDefault(url, signal) {
  const r = await fetch(url, { signal });
  if (!r.ok) throw new Error(`error ${r.status}`);
  return new Uint8Array(await r.arrayBuffer());
}

// Run `worker` over `items` with at most `limit` running at once.
async function pool(items, limit, worker) {
  let next = 0;
  const runners = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (next < items.length) {
      const i = next++;
      await worker(items[i], i);
    }
  });
  await Promise.all(runners);
}

// options: { format, after, before, withFiles, signal, log, onProgress, fetchFile }
// Returns { results: [{ channel, count, error, files, missingFiles }], download, stopped }.
// download is { filename, parts, mime } or null if nothing was exported.
export async function runExport(client, channels, options) {
  const { format = "html", after, before, withFiles = false, signal } = options;
  const log = options.log || (() => {});
  const onProgress = options.onProgress || (() => {});
  const fetchFile = options.fetchFile || fetchFileDefault;
  const exportedAt = new Date();
  const outputs = [];
  const results = [];
  let stopped = false;

  for (let i = 0; i < channels.length; i++) {
    const channel = channels[i];
    const base = exportBaseName(channel);
    const progress = (fraction, detail) => onProgress({ index: i, total: channels.length, channel, fraction, detail });
    progress(0, "Reading messages…");
    log(`${channel.name}: reading messages`);
    try {
      const messages = [];
      for await (const m of client.getMessages(channel.id, {
        after, before, signal,
        onProgress: (f) => progress(withFiles ? f * 0.8 : f, `${(messages.length + 1).toLocaleString()} messages read…`),
      })) {
        messages.push(m);
      }

      const files = new Map(); // url -> { path, data }
      let missingFiles = 0;
      if (withFiles) {
        const assets = assetsToDownload(messages);
        let done = 0;
        await pool(assets, 4, async (asset) => {
          const path = `${base}_Files/${safeFileName(asset.name)}`;
          for (let attempt = 0; ; attempt++) {
            try {
              files.set(asset.url, { path, data: await fetchFile(asset.url, signal) });
              break;
            } catch (e) {
              if (isAbort(e) || (signal && signal.aborted)) throw e;
              if (attempt === 2) {
                missingFiles++;
                log(`${channel.name}: couldn't save ${asset.name} (${e.message}); the export links to it instead`);
                break;
              }
            }
          }
          done++;
          progress(0.8 + 0.2 * (done / assets.length), `Saving files: ${done.toLocaleString()} of ${assets.length.toLocaleString()}`);
        });
      }

      const asset = (url) => {
        const f = files.get(url);
        if (!f) return url;
        return format === "html" ? f.path.split("/").map(encodeURIComponent).join("/") : f.path;
      };
      outputs.push({ name: `${base}.${FORMATS[format].ext}`, data: exportConversation(channel, messages, { format, after, before, exportedAt, asset }) });
      for (const f of files.values()) outputs.push({ name: f.path, data: f.data });
      results.push({ channel, count: messages.length, files: files.size, missingFiles });
      log(`${channel.name}: ${messages.length.toLocaleString()} messages${withFiles ? `, ${files.size.toLocaleString()} files` : ""}`);
      progress(1, `${messages.length.toLocaleString()} messages`);
    } catch (e) {
      if (isAbort(e)) {
        stopped = true;
        log(`Stopped while exporting ${channel.name}`);
        break;
      }
      if (e.fatal) throw e;
      results.push({ channel, count: 0, error: e.message });
      log(`${channel.name}: skipped (${e.message})`);
    }
  }

  return { results, stopped, download: packDownload(outputs, format, exportedAt) };
}

function packDownload(outputs, format, date) {
  if (!outputs.length) return null;
  if (outputs.length === 1) {
    return { filename: outputs[0].name, parts: [outputs[0].data], mime: `${FORMATS[format].mime};charset=utf-8` };
  }
  const zip = new ZipWriter();
  for (const o of outputs) zip.add(o.name, o.data, date);
  const stamp = `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
  return { filename: `Discord DMs ${stamp}.zip`, parts: zip.finish(), mime: "application/zip" };
}
