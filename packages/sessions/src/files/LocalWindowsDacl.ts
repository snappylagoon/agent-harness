/// <reference path="../selfedit/SecretFilesAssets.d.ts" />
import { tmpdir } from "node:os";
import { withTimeout } from "@agent-harness/core/Async";
import { selfEditWindowsTools } from "../selfedit/Windows";
import nativeScript from "./LocalWindowsDacl.ps1" with { type: "text" };

const command = Buffer.from(nativeScript + "\nTest-LocalWindowsNamespace", "utf16le").toString("base64");

/** A fresh native read per operation. Failure never grants a cleanup capability.
 * Names travel over stdin as data, never as PowerShell source or shell arguments. */
export async function windowsPrivateNamespace(root: string, directories: readonly string[], files: readonly string[]): Promise<boolean> {
  if (process.platform !== "win32") return false;
  try {
    const tools = selfEditWindowsTools(tmpdir());
    return await withTimeout(20, async signal => {
      const child = Bun.spawn([tools.executable, "-NoProfile", "-NonInteractive", "-EncodedCommand", command], {
        env: tools.environment, stdin: new TextEncoder().encode(JSON.stringify({ root, directories, files })),
        stdout: "pipe", stderr: "ignore", timeout: 20_000, windowsHide: true,
      });
      const reader = child.stdout.getReader();
      const stop = () => { try { child.kill(); } catch { /* Already exited. */ } void reader.cancel().catch(() => undefined); };
      signal.addEventListener("abort", stop, { once: true });
      try {
        let output = "";
        let bytes = 0;
        const decoder = new TextDecoder("utf-8", { fatal: true });
        for (;;) {
          const part = await reader.read();
          if (part.done) break;
          bytes += part.value.byteLength;
          if (bytes > 64) return false;
          output += decoder.decode(part.value, { stream: true });
        }
        output += decoder.decode();
        return await child.exited === 0 && output.trim() === "local_acl_verified";
      } finally {
        signal.removeEventListener("abort", stop);
        reader.releaseLock();
        if (child.exitCode === null) stop();
      }
    });
  } catch { return false; }
}
