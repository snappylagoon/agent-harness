import { createHash } from "node:crypto";
import { closeSync, existsSync, lstatSync, openSync, readSync } from "node:fs";
import { dirname, isAbsolute, resolve } from "node:path";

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
