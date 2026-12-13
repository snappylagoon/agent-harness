import { Inflate } from "fflate";

import { FileExtractionCode, FileExtractionError } from "@agent-harness/sessions/files/Extractor";
import type { IFileLimits } from "@agent-harness/sessions/files/Extractor";

// A small, safe zip reader for Office files (docs/EXTRACTION.md, Safety). It reads the central directory itself, checks what
// every entry declares BEFORE inflating anything, and inflates only the entries the caller asks for, in memory, counting the
// bytes that really come out so a header that lies cannot get past. Nothing is written to disk and an entry name is only ever
// a lookup key.

const EOCD = 0x06054b50;
const CENTRAL = 0x02014b50;
const LOCAL = 0x04034b50;
const MAX_ENTRIES = 10_000;
const CHUNK = 4 * 1024;

type Entry = { readonly name: string; readonly method: number; readonly compressed: number; readonly size: number; readonly offset: number };

function corrupt(message: string): FileExtractionError {
  return new FileExtractionError(FileExtractionCode.Corrupt, message);
}

/** A name that points outside the archive or is not a plain path: such an entry is never read. */
function isPlainName(name: string): boolean {
  return !(name.startsWith("/") || name.includes("\\") || name.includes("\0") || /(^|\/)\.\.(\/|$)/.test(name) || /^[a-z]:/i.test(name));
}

export class SafeZip {
  private readonly view: DataView;
  private readonly entries = new Map<string, Entry>();
  private inflated = 0;
  /** Entry names that were skipped because they were not plain paths. */
  readonly ignored: string[] = [];

  constructor(
    private readonly bytes: Uint8Array,
    private readonly limits: IFileLimits,
  ) {
    this.view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    this.readDirectory();
  }

  /** Whether the archive has an entry of exactly this name. */
  has(name: string): boolean {
    return this.entries.has(name);
  }

  /** The names of the entries, in the archive order, that start with a prefix. */
  names(prefix = ""): string[] {
    return [...this.entries.keys()].filter((name) => name.startsWith(prefix));
  }

  /** The entry inflated in memory, or undefined when the archive has none of that name. */
  read(name: string): Uint8Array | undefined {
    const entry = this.entries.get(name);
    return entry === undefined ? undefined : this.inflate(entry);
  }

  readText(name: string): string | undefined {
    const data = this.read(name);
    return data === undefined ? undefined : new TextDecoder("utf-8").decode(data);
  }

  private readDirectory(): void {
    const { view, bytes, limits } = this;
    let eocd = -1;
    for (let at = bytes.length - 22; at >= Math.max(0, bytes.length - 22 - 0xffff); at--) {
      if (view.getUint32(at, true) === EOCD) {
        eocd = at;
        break;
      }
    }
    if (eocd < 0) {
      throw corrupt("not a zip archive: no end-of-central-directory record");
    }
    const count = view.getUint16(eocd + 10, true);
    const directorySize = view.getUint32(eocd + 12, true);
    let at = view.getUint32(eocd + 16, true);
    if (count === 0xffff || directorySize === 0xffffffff || at === 0xffffffff) {
      throw corrupt("zip64 archives are not supported");
    }
    if (count > MAX_ENTRIES) {
      throw new FileExtractionError(FileExtractionCode.LimitExceeded, `zip has ${count} entries, over ${MAX_ENTRIES}`, "maxUnzippedBytes");
    }
    let declaredTotal = 0;
    let compressedTotal = 0;
    for (let i = 0; i < count; i++) {
      if (at + 46 > bytes.length || view.getUint32(at, true) !== CENTRAL) {
        throw corrupt("zip central directory is damaged");
      }
      const method = view.getUint16(at + 10, true);
      const compressed = view.getUint32(at + 20, true);
      const size = view.getUint32(at + 24, true);
      const nameLength = view.getUint16(at + 28, true);
      const extraLength = view.getUint16(at + 30, true);
      const commentLength = view.getUint16(at + 32, true);
      const offset = view.getUint32(at + 42, true);
      const nameEnd = at + 46 + nameLength;
      if (nameEnd > bytes.length) {
        throw corrupt("zip central directory is damaged");
      }
      const name = new TextDecoder("utf-8").decode(bytes.subarray(at + 46, nameEnd));
      at = nameEnd + extraLength + commentLength;
      declaredTotal += size;
      compressedTotal += compressed;
      if (size > limits.maxUnzippedBytes || declaredTotal > limits.maxUnzippedBytes) {
        throw new FileExtractionError(
          FileExtractionCode.LimitExceeded,
          `zip declares ${declaredTotal} bytes unzipped, over maxUnzippedBytes ${limits.maxUnzippedBytes}`,
          "maxUnzippedBytes",
        );
      }
      if (size > 1024 && size > Math.max(compressed, 1) * limits.maxCompressionRatio) {
        throw new FileExtractionError(
          FileExtractionCode.LimitExceeded,
          `zip entry declares ${size} bytes from ${compressed}, over maxCompressionRatio ${limits.maxCompressionRatio}`,
          "maxCompressionRatio",
        );
      }
      if (name.endsWith("/")) {
        continue;
      }
      if (!isPlainName(name)) {
        this.ignored.push(name);
        continue;
      }
      this.entries.set(name, { name, method, compressed, size, offset });
    }
    if (declaredTotal > 1024 && declaredTotal > Math.max(compressedTotal, 1) * limits.maxCompressionRatio) {
      throw new FileExtractionError(
        FileExtractionCode.LimitExceeded,
        `zip declares ${declaredTotal} bytes from ${compressedTotal}, over maxCompressionRatio ${limits.maxCompressionRatio}`,
        "maxCompressionRatio",
      );
    }
  }

  private inflate(entry: Entry): Uint8Array {
    const { view, bytes, limits } = this;
    if (entry.offset + 30 > bytes.length || view.getUint32(entry.offset, true) !== LOCAL) {
      throw corrupt(`zip entry '${entry.name}' has no local header`);
    }
    const start = entry.offset + 30 + view.getUint16(entry.offset + 26, true) + view.getUint16(entry.offset + 28, true);
    const end = start + entry.compressed;
    if (end > bytes.length) {
      throw corrupt(`zip entry '${entry.name}' runs past the end of the file`);
    }
    const packed = bytes.subarray(start, end);
    if (entry.method === 0) {
      this.account(packed.length, entry);
      return packed.slice();
    }
    if (entry.method !== 8) {
      throw corrupt(`zip entry '${entry.name}' uses compression method ${entry.method}`);
    }
    // The header's size is a claim: what comes out is counted, and the first byte past the claim or past the budget stops it.
    const allowed = Math.min(entry.size, limits.maxUnzippedBytes - this.inflated);
    const parts: Uint8Array[] = [];
    let total = 0;
    const stream = new Inflate((chunk) => {
      total += chunk.length;
      if (total > allowed) {
        throw this.overrun(entry, total);
      }
      parts.push(chunk);
    });
    try {
      for (let at = 0; at < packed.length; at += CHUNK) {
        stream.push(packed.subarray(at, Math.min(at + CHUNK, packed.length)), at + CHUNK >= packed.length);
      }
    } catch (error) {
      throw error instanceof FileExtractionError ? error : corrupt(`zip entry '${entry.name}' does not inflate`);
    }
    if (total !== entry.size) {
      throw corrupt(`zip entry '${entry.name}' inflated to ${total} bytes, its header says ${entry.size}`);
    }
    this.inflated += total;
    const out = new Uint8Array(total);
    let at = 0;
    for (const part of parts) {
      out.set(part, at);
      at += part.length;
    }
    return out;
  }

  private account(length: number, entry: Entry): void {
    this.inflated += length;
    if (this.inflated > this.limits.maxUnzippedBytes || length > entry.size) {
      throw this.overrun(entry, this.inflated);
    }
  }

  private overrun(entry: Entry, total: number): FileExtractionError {
    const lied = total > entry.size;
    return new FileExtractionError(
      FileExtractionCode.LimitExceeded,
      lied
        ? `zip entry '${entry.name}' inflates past the ${entry.size} bytes its header declares`
        : `zip inflates past maxUnzippedBytes ${this.limits.maxUnzippedBytes}`,
      "maxUnzippedBytes",
    );
  }
}
