import { closeSync, mkdirSync, openSync, writeSync } from "node:fs";
import { dirname } from "node:path";

const SPILL_MAX_BYTES = 50 * 1024 * 1024;

/**
 * Output kept to `max` bytes (the first and the last half, a marker for the cut). When it is cut, the whole output is also written to `spillPath`
 * (up to 50 MB); a short output leaves no file. A minimal mirror of `OutputCap` in `packages/agent`, which this package may not import.
 */
export class Capture {
  private readonly head: Buffer[] = [];
  private headBytes = 0;
  private tail: Buffer[] = [];
  private tailBytes = 0;
  private total = 0;
  private pending: Buffer[] | null = [];
  private fd: number | null = null;
  private written = 0;

  constructor(
    private readonly max: number,
    private readonly spillPath: string,
  ) {}

  push(chunk: Buffer): void {
    this.total += chunk.length;
    this.spill(chunk);
    const half = Math.floor(this.max / 2);
    let rest = chunk;
    if (this.headBytes < half) {
      const take = rest.subarray(0, half - this.headBytes);
      this.head.push(take);
      this.headBytes += take.length;
      rest = rest.subarray(take.length);
    }
    if (rest.length === 0) {
      return;
    }
    this.tail.push(rest);
    this.tailBytes += rest.length;
    while (this.tailBytes - (this.tail[0]?.length ?? 0) >= half) {
      this.tailBytes -= this.tail.shift()?.length ?? 0;
    }
  }

  private spill(chunk: Buffer): void {
    if (this.pending !== null) {
      this.pending.push(chunk);
      if (this.total <= this.max) {
        return;
      }
      const earlier = this.pending;
      this.pending = null;
      try {
        mkdirSync(dirname(this.spillPath), { recursive: true });
        this.fd = openSync(this.spillPath, "w");
      } catch {
        return;
      }
      for (const one of earlier) {
        this.write(one);
      }
      return;
    }
    this.write(chunk);
  }

  private write(chunk: Buffer): void {
    if (this.fd === null) {
      return;
    }
    const part = chunk.subarray(0, Math.max(0, SPILL_MAX_BYTES - this.written));
    try {
      writeSync(this.fd, part);
      this.written += part.length;
    } catch {
      // the file is incomplete; the text is still right
    }
  }

  /** Close the file and return the text, the bytes cut and the spill path when a file holds the output. */
  finish(): { readonly text: string; readonly cut: number; readonly spillPath?: string } {
    if (this.fd !== null) {
      try {
        closeSync(this.fd);
      } catch {
        // closed already
      }
    }
    const spilled = this.fd !== null;
    this.pending = null;
    const half = Math.floor(this.max / 2);
    const all = Buffer.concat(this.tail);
    const tail = all.subarray(Math.max(0, all.length - half));
    const cut = this.total - this.headBytes - tail.length;
    const head = Buffer.concat(this.head).toString("utf8");
    if (cut <= 0) {
      return { text: head + tail.toString("utf8"), cut: 0 };
    }
    const where = spilled ? `; full output in ${this.spillPath}` : "";
    const text = `${head}\n... [${cut} bytes cut${where}] ...\n${tail.toString("utf8")}`;
    return spilled ? { text, cut, spillPath: this.spillPath } : { text, cut };
  }
}
