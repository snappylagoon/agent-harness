// Writes placeholder icons (a flat rounded square) so the shell has the files `tauri-build` insists on. Replace them with the real artwork:
// `bun run tauri icon <source.png>` makes the full set, including the macOS .icns this script does not.
//
//   bun scripts/MakeIcons.ts
import { mkdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { deflateSync } from "node:zlib";

const OUT = resolve(import.meta.dir, "..", "src-tauri", "icons");
const ACCENT = [0x3b, 0x5b, 0xdb] as const;

const crcTable = Array.from({ length: 256 }, (_, n) => {
  let c = n;
  for (let k = 0; k < 8; k += 1) {
    c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  }
  return c >>> 0;
});
const crc32 = (bytes: Uint8Array): number => {
  let c = 0xffffffff;
  for (const byte of bytes) {
    c = crcTable[(c ^ byte) & 0xff]! ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
};

const chunk = (type: string, data: Uint8Array): Uint8Array => {
  const out = new Uint8Array(12 + data.length);
  const view = new DataView(out.buffer);
  view.setUint32(0, data.length);
  out.set(new TextEncoder().encode(type), 4);
  out.set(data, 8);
  view.setUint32(8 + data.length, crc32(out.subarray(4, 8 + data.length)));
  return out;
};

/** An RGBA PNG: the accent colour inside a rounded square, transparent outside. */
export function png(size: number): Uint8Array {
  const radius = size * 0.22;
  const raw = new Uint8Array(size * (size * 4 + 1));
  for (let y = 0; y < size; y += 1) {
    raw[y * (size * 4 + 1)] = 0; // filter: none
    for (let x = 0; x < size; x += 1) {
      const dx = Math.max(radius - x - 0.5, x + 0.5 - (size - radius), 0);
      const dy = Math.max(radius - y - 0.5, y + 0.5 - (size - radius), 0);
      const inside = Math.hypot(dx, dy) <= radius;
      const at = y * (size * 4 + 1) + 1 + x * 4;
      raw.set(inside ? [...ACCENT, 255] : [0, 0, 0, 0], at);
    }
  }
  const header = new Uint8Array(13);
  const view = new DataView(header.buffer);
  view.setUint32(0, size);
  view.setUint32(4, size);
  header.set([8, 6, 0, 0, 0], 8); // 8 bit, RGBA, deflate, adaptive filter, no interlace
  const parts = [new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk("IHDR", header), chunk("IDAT", deflateSync(raw)), chunk("IEND", new Uint8Array())];
  return Uint8Array.from(parts.flatMap((part) => [...part]));
}

/** An .ico that holds PNG images (Windows reads those since Vista). */
export function ico(sizes: readonly number[]): Uint8Array {
  const images = sizes.map((size) => ({ size, data: png(size) }));
  const head = new Uint8Array(6 + 16 * images.length);
  const view = new DataView(head.buffer);
  view.setUint16(2, 1, true); // type: icon
  view.setUint16(4, images.length, true);
  let offset = head.length;
  images.forEach(({ size, data }, index) => {
    const at = 6 + 16 * index;
    head[at] = size >= 256 ? 0 : size;
    head[at + 1] = size >= 256 ? 0 : size;
    view.setUint16(at + 4, 1, true); // planes
    view.setUint16(at + 6, 32, true); // bits per pixel
    view.setUint32(at + 8, data.length, true);
    view.setUint32(at + 12, offset, true);
    offset += data.length;
  });
  return Uint8Array.from([...head, ...images.flatMap(({ data }) => [...data])]);
}

if (import.meta.main) {
  mkdirSync(OUT, { recursive: true });
  writeFileSync(join(OUT, "32x32.png"), png(32));
  writeFileSync(join(OUT, "128x128.png"), png(128));
  writeFileSync(join(OUT, "128x128@2x.png"), png(256));
  writeFileSync(join(OUT, "icon.png"), png(512));
  writeFileSync(join(OUT, "icon.ico"), ico([32, 64, 128, 256]));
  console.log(`icons written to ${OUT}`);
}
