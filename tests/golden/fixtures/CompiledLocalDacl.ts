/// <reference path="../../../packages/sessions/src/selfedit/SecretFilesAssets.d.ts" />
// Test-only compiled entry: no host, server, CLI or production diagnostic hook.
import nativeScript from "../../../packages/sessions/src/files/LocalWindowsDacl.ps1" with { type: "text" };
import fixtureScript from "./CompiledLocalDacl.ps1" with { type: "text" };
import { selfEditWindowsTools } from "../../../packages/sessions/src/selfedit/Windows";
import { randomBytes } from "node:crypto";

if (process.platform !== "win32") throw new Error("compiled DACL probe requires Windows");
const nonce = randomBytes(16).toString("hex");
const unicode = 'probe/\u00e9-\u4e2d-\u{1f642}/[quote"].json';
const tools = selfEditWindowsTools(process.cwd());
const command = Buffer.from(`${nativeScript}\n${fixtureScript}`, "utf16le").toString("base64");
const child = Bun.spawn([tools.executable, "-NoProfile", "-NonInteractive", "-EncodedCommand", command], {
  cwd: process.cwd(), env: tools.environment,
  stdin: new TextEncoder().encode(JSON.stringify({ nonce, unicode })),
  stdout: "pipe", stderr: "pipe", timeout: 20_000, windowsHide: true,
});
async function bounded(stream: ReadableStream<Uint8Array>): Promise<string> {
  const reader = stream.getReader();
  const chunks: Uint8Array[] = [];
  let bytes = 0;
  try {
    while (true) {
      const part = await reader.read();
      if (part.done) break;
      bytes += part.value.byteLength;
      if (bytes > 4096) throw new Error("compiled DACL probe output limit");
      chunks.push(part.value);
    }
  } finally { reader.releaseLock(); }
  return Buffer.concat(chunks).toString("utf8");
}
try {
  const [code, stdout, stderr] = await Promise.all([child.exited, bounded(child.stdout), bounded(child.stderr)]);
  if (code !== 0 || stderr !== "" || stdout.trim() !== `local_dacl_probe_verified ${nonce} cases=3 unicode=1`) {
    throw new Error("compiled DACL probe refused or incomplete");
  }
  console.log("compiled_local_dacl_verified cases=3 unicode=1");
} catch {
  child.kill();
  console.error("compiled_local_dacl_failed");
  process.exitCode = 1;
}
