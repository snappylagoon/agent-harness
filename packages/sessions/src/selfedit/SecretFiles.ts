/// <reference path="./SecretFilesAssets.d.ts" />
import { chmodSync, closeSync, constants, fstatSync, fsyncSync, linkSync, lstatSync, openSync, readSync, realpathSync, unlinkSync, writeSync } from "node:fs";
import { dirname, parse, resolve } from "node:path";
import { selfEditWindowsTools } from "./Windows";
import nativeScript from "./SecretFiles.ps1" with { type: "text" };

/** Fail closed on links, including any ancestor. Called again by the Windows handle owner. */
export function noLinks(path: string): void {
  let current = resolve(path);
  for (;;) {
    if (lstatSync(current).isSymbolicLink()) throw new Error("Preparation path is a link");
    if (current === parse(current).root) break;
    current = dirname(current);
  }
  if (realpathSync(path).toLowerCase() !== resolve(path).toLowerCase()) throw new Error("Preparation path is not canonical");
}

export interface SecretFilePort {
  restrictDirectory(path: string): void | Promise<void>;
  copy(source: string, destination: string, signal?: AbortSignal): void | Promise<void>;
  verify(source: string, destination: string): void | Promise<void>;
}

async function windows(action: string, path: string, destination = "", signal?: AbortSignal): Promise<void> {
  if (signal?.aborted) throw new Error("Preparation cancelled");
  // Embed the helper in Bun bundles/compiled hosts; no runtime source-tree asset lookup.
  const command = Buffer.from(`& {\n${nativeScript}\n} $env:SELF_EDIT_ACTION $env:SELF_EDIT_SOURCE $env:SELF_EDIT_DESTINATION`, "utf16le").toString("base64");
  const tools = selfEditWindowsTools(action === "restrict" ? path : dirname(destination));
  const child = Bun.spawn([tools.executable, "-NoProfile", "-NonInteractive", "-EncodedCommand", command], {
    stdout: "pipe", stderr: "pipe", timeout: 20_000,
    // No application env/credentials are inherited by the trusted helper.
    env: { ...tools.environment, SELF_EDIT_ACTION: action, SELF_EDIT_SOURCE: path, SELF_EDIT_DESTINATION: destination },
  });
  const cancel = () => child.kill();
  signal?.addEventListener("abort", cancel, { once: true });
  let exitCode: number;
  try { exitCode = await child.exited; } finally { signal?.removeEventListener("abort", cancel); }
  // Native diagnostics may include content from an unexpected file: never forward them.
  if (signal?.aborted) throw new Error("Preparation cancelled");
  if (exitCode !== 0) throw new Error("Trusted Windows secret operation refused or timed out");
}

function posixVerify(source: number, destination: number): void {
  if (!fstatSync(source).isFile() || !fstatSync(destination).isFile()) throw new Error("Secret must be a regular file");
  const a = Buffer.alloc(65536), b = Buffer.alloc(65536);
  for (let offset = 0;;) {
    const n = readSync(source, a, 0, a.length, offset);
    const m = readSync(destination, b, 0, b.length, offset);
    if (n !== m || !a.subarray(0, n).equals(b.subarray(0, m))) throw new Error("Secret verification failed");
    if (n === 0) break;
    offset += n;
  }
}

function posixFiles(source: string, destination: string, copy: boolean): void {
  noLinks(source);
  noLinks(dirname(destination));
  const src = openSync(source, constants.O_RDONLY | constants.O_NOFOLLOW);
  const before = fstatSync(src);
  let dst: number | undefined;
  const target = copy ? `${destination}.partial` : destination;
  try {
    if (!fstatSync(src).isFile()) throw new Error("Secret must be a regular file");
    dst = openSync(target, copy ? constants.O_CREAT | constants.O_EXCL | constants.O_RDWR | constants.O_NOFOLLOW : constants.O_RDONLY | constants.O_NOFOLLOW, 0o600);
    if (copy) {
      const buffer = Buffer.alloc(65536);
      for (;;) {
        const n = readSync(src, buffer);
        if (n === 0) break;
        for (let offset = 0; offset < n;) offset += writeSync(dst, buffer, offset, n - offset);
      }
      fsyncSync(dst);
    }
    if ((fstatSync(dst).mode & 0o777) !== 0o600) throw new Error("Secret permissions are not restricted");
    posixVerify(src, dst);
    const after = fstatSync(src);
    if (before.size !== after.size || before.mtimeMs !== after.mtimeMs || before.ctimeMs !== after.ctimeMs) throw new Error("Source changed during provisioning");
    // link is atomic and refuses an existing destination; rename would overwrite it.
    if (copy) linkSync(target, destination);
  } finally {
    closeSync(src);
    if (dst !== undefined) closeSync(dst);
    if (copy) { try { unlinkSync(target); } catch { /* exclusive partial may not exist */ } }
  }
}

/** Trusted I/O only; neither values nor digests cross this port. */
export const trustedSecretFiles: SecretFilePort = {
  async restrictDirectory(path) {
    noLinks(path);
    if (process.platform === "win32") await windows("restrict", path);
    else {
      chmodSync(path, 0o700);
      if ((lstatSync(path).mode & 0o777) !== 0o700) throw new Error("Directory permissions are not restricted");
    }
  },
  async copy(source, destination, signal) {
    if (process.platform === "win32") await windows("copy", source, destination, signal);
    else posixFiles(source, destination, true);
  },
  async verify(source, destination) {
    if (process.platform === "win32") await windows("verify", source, destination);
    else posixFiles(source, destination, false);
  },
};
