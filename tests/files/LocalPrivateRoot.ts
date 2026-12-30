/// <reference path="../../packages/sessions/src/selfedit/SecretFilesAssets.d.ts" />
import { mkdirSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { selfEditWindowsTools } from "@agent-harness/sessions/selfedit/Windows";
import createScript from "./LocalPrivateRoot.ps1" with { type: "text" };
import verifyScript from "../../packages/sessions/src/files/LocalWindowsDacl.ps1" with { type: "text" };

function windowsScript(script: string, input: Uint8Array): { exitCode: number; output: string } {
  const tools = selfEditWindowsTools(tmpdir());
  const result = Bun.spawnSync([tools.executable, "-NoProfile", "-NonInteractive", "-EncodedCommand", Buffer.from(script, "utf16le").toString("base64")], {
    env: tools.environment, stdin: input, stdout: "pipe", stderr: "ignore", timeout: 20_000, windowsHide: true,
  });
  return { exitCode: result.exitCode, output: new TextDecoder("utf-8", { fatal: true }).decode(result.stdout).trim() };
}

/** Track the brand-new container before provisioning, so existing fixture teardown
 * owns it even after a failure. No caller-supplied existing path can be restricted. */
export function newPrivateLocalRoot(prefix: string, track: (container: string) => void): string {
  const container = mkdtempSync(join(tmpdir(), prefix));
  track(container);
  const root = join(container, "private-é-漢字");
  if (process.platform === "win32") {
    const result = windowsScript(createScript, new TextEncoder().encode(JSON.stringify({ parent: container, path: root })));
    if (result.exitCode !== 0 || result.output !== "local_fixture_created") throw new Error("New private Windows fixture creation refused.");
  } else mkdirSync(root, { mode: 0o700 });
  return root;
}

/** Exercise the real binary stdin boundary, including malformed byte sequences. */
export function nativeLocalDaclInput(input: Uint8Array): { exitCode: number; output: string } {
  if (process.platform !== "win32") throw new Error("Windows fixture required.");
  return windowsScript(verifyScript + "\nTest-LocalWindowsNamespace", input);
}
