// Minimal ZIP writer (files stored without compression). Enough for exports:
// text compresses poorly next to photos and videos, which are already
// compressed, and storing keeps this small and fast.

const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();

export function crc32(bytes) {
  let c = 0xffffffff;
  for (let i = 0; i < bytes.length; i++) c = CRC_TABLE[(c ^ bytes[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

const encoder = new TextEncoder();
const MAX = 0xffffffff;

function dosDateTime(d) {
  const time = (d.getHours() << 11) | (d.getMinutes() << 5) | Math.floor(d.getSeconds() / 2);
  const date = ((Math.max(d.getFullYear(), 1980) - 1980) << 9) | ((d.getMonth() + 1) << 5) | d.getDate();
  return { time, date };
}

export class ZipWriter {
  constructor() {
    this.parts = [];
    this.central = [];
    this.offset = 0;
    this.names = new Set();
  }

  // A name not used yet in this archive ("a.txt" -> "a (2).txt").
  uniqueName(name) {
    let candidate = name;
    for (let i = 2; this.names.has(candidate.toLowerCase()); i++) {
      candidate = name.replace(/(\.[^./]*)?$/, (ext) => ` (${i})${ext || ""}`);
    }
    this.names.add(candidate.toLowerCase());
    return candidate;
  }

  // data: string or Uint8Array. Returns the name used.
  add(name, data, date = new Date()) {
    const bytes = typeof data === "string" ? encoder.encode(data) : data;
    name = this.uniqueName(name);
    const nameBytes = encoder.encode(name);
    if (bytes.length >= MAX || this.offset >= MAX) throw new Error("The export is too large for one ZIP file (over 4 GB). Export fewer conversations at a time.");
    const crc = crc32(bytes);
    const { time, date: day } = dosDateTime(date);

    const local = new DataView(new ArrayBuffer(30));
    local.setUint32(0, 0x04034b50, true);
    local.setUint16(4, 20, true); // version needed
    local.setUint16(6, 0x0800, true); // UTF-8 names
    local.setUint16(8, 0, true); // stored
    local.setUint16(10, time, true);
    local.setUint16(12, day, true);
    local.setUint32(14, crc, true);
    local.setUint32(18, bytes.length, true);
    local.setUint32(22, bytes.length, true);
    local.setUint16(26, nameBytes.length, true);
    local.setUint16(28, 0, true);

    const central = new DataView(new ArrayBuffer(46));
    central.setUint32(0, 0x02014b50, true);
    central.setUint16(4, 20, true);
    central.setUint16(6, 20, true);
    central.setUint16(8, 0x0800, true);
    central.setUint16(10, 0, true);
    central.setUint16(12, time, true);
    central.setUint16(14, day, true);
    central.setUint32(16, crc, true);
    central.setUint32(20, bytes.length, true);
    central.setUint32(24, bytes.length, true);
    central.setUint16(28, nameBytes.length, true);
    central.setUint32(42, this.offset, true);

    this.parts.push(new Uint8Array(local.buffer), nameBytes, bytes);
    this.central.push(new Uint8Array(central.buffer), nameBytes);
    this.offset += 30 + nameBytes.length + bytes.length;
    return name;
  }

  // The archive as an array of parts for new Blob(parts).
  finish() {
    const centralSize = this.central.reduce((n, p) => n + p.length, 0);
    const count = this.central.length / 2;
    if (count > 0xffff) throw new Error("Too many files for one ZIP (over 65,535). Export fewer conversations at a time.");
    const end = new DataView(new ArrayBuffer(22));
    end.setUint32(0, 0x06054b50, true);
    end.setUint16(8, count, true);
    end.setUint16(10, count, true);
    end.setUint32(12, centralSize, true);
    end.setUint32(16, this.offset, true);
    return [...this.parts, ...this.central, new Uint8Array(end.buffer)];
  }
}
