import { createHash, randomUUID } from "node:crypto";
import { closeSync, copyFileSync, existsSync, fsyncSync, lstatSync, openSync, readFileSync, readSync, renameSync, unlinkSync, writeFileSync } from "node:fs";
import { dirname, isAbsolute, join, relative, resolve } from "node:path";
import { z } from "zod";

function assertSwapPath(path: string, kind: "file" | "directory"): void {
  if (!isAbsolute(path) || path.startsWith("\\\\") || path.startsWith("//")) throw new Error("swap_nonlocal_path");
  for (let current = resolve(path);;) {
    if (existsSync(current) && lstatSync(current).isSymbolicLink()) throw new Error("swap_reparse_path");
    const parent = dirname(current);
    if (parent === current) break;
    current = parent;
  }
  if (existsSync(path) && (kind === "file" ? !lstatSync(path).isFile() : !lstatSync(path).isDirectory())) throw new Error("swap_path_kind");
}
export function assertSwapFile(path: string): void { assertSwapPath(path, "file"); }
export function assertSwapDirectory(path: string): void { assertSwapPath(path, "directory"); if (!existsSync(path)) throw new Error("swap_directory_missing"); }
export function swapDigest(path: string): string {
  assertSwapFile(path);
  // Bound memory and close the read handle before activation or replacement.
  const fd = openSync(path, "r");
  const hash = createHash("sha256"); const buffer = Buffer.allocUnsafe(64 * 1024);
  try { for (;;) { const size = readSync(fd, buffer, 0, buffer.length, null); if (size === 0) break; hash.update(buffer.subarray(0, size)); } }
  finally { closeSync(fd); }
  return hash.digest("hex");
}
export function flushSwapFile(path: string): void {
  const fd = openSync(path, "r+");
  try { fsyncSync(fd); } finally { closeSync(fd); }
}
/** Native owner must hold the restricted deployment root/lease across each operation. */
export function publishSwapFile(path: string, bytes: string | Buffer): void {
  assertSwapFile(path);
  const temporary = `${path}.${randomUUID()}.partial`;
  const fd = openSync(temporary, "wx", 0o600);
  try { writeFileSync(fd, bytes); fsyncSync(fd); } finally { closeSync(fd); }
  renameSync(temporary, path);
}
export function placeSwapArtifact(source: string, destination: string, digest: string): void {
  assertSwapFile(destination);
  if (swapDigest(source) !== digest) throw new Error("swap_artifact_digest_mismatch");
  if (existsSync(destination)) {
    if (swapDigest(destination) !== digest) throw new Error("swap_immutable_artifact_conflict");
    return;
  }
  const temporary = `${destination}.${randomUUID()}.partial`;
  copyFileSync(source, temporary);
  flushSwapFile(temporary);
  if (swapDigest(temporary) !== digest) throw new Error("swap_artifact_copy_mismatch");
  renameSync(temporary, destination);
}

/** Immutable per-operation intent/result files. Unknown/torn files are never overwritten as successful facts. */
export class SwapFacts {
  constructor(readonly root: string, private readonly planDigest: string, private readonly assertRestricted: () => void) {}
  read<T>(operation: string, stage: "intent" | "result", schema: z.ZodType<T>): T | null {
    this.assertRestricted();
    const path = this.path(operation, stage);
    if (!existsSync(path)) return null;
    try {
      assertSwapFile(path);
      const wrapper = z.object({ planDigest: z.literal(this.planDigest), checksum: z.string(), value: schema }).strict().parse(JSON.parse(readFileSync(path, "utf8")));
      if (createHash("sha256").update(JSON.stringify(wrapper.value)).digest("hex") !== wrapper.checksum) throw new Error();
      return wrapper.value;
    } catch { throw new Error("swap_fact_corrupt"); }
  }
  write<T>(operation: string, stage: "intent" | "result", value: T, schema: z.ZodType<T>): T {
    this.assertRestricted();
    const parsed = schema.parse(value);
    const previous = this.read(operation, stage, schema);
    if (previous !== null) {
      if (JSON.stringify(previous) !== JSON.stringify(parsed)) throw new Error("swap_fact_conflict");
      return previous;
    }
    publishSwapFile(this.path(operation, stage), JSON.stringify({ planDigest: this.planDigest, checksum: createHash("sha256").update(JSON.stringify(parsed)).digest("hex"), value: parsed }));
    return structuredClone(parsed);
  }
  private path(operation: string, stage: string): string {
    if (!/^[a-z_]{1,48}$/.test(operation)) throw new Error("swap_invalid_operation");
    const path = join(this.root, `${operation}.${stage}.json`);
    if (relative(this.root, path).startsWith("..")) throw new Error("swap_path_escape");
    return path;
  }
}
export function removeStoppedSqliteSidecars(database: string): void {
  for (const suffix of ["-wal", "-shm"]) if (existsSync(database + suffix)) { assertSwapFile(database + suffix); unlinkSync(database + suffix); }
}
