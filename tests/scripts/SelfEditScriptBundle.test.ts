import { expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { createClient } from "@agent-harness/client-sdk";
import { swapDigest } from "../../scripts/selfedit/SwapFiles";
import { withTimeout } from "@agent-harness/core/Async";
import { HARNESS_NAME } from "@agent-harness/core/Identity";

test("relocated trusted script closure opens real SQLite and SDK without workspace imports", async () => {
  if (process.platform !== "win32") return;
  const root = mkdtempSync(join(tmpdir(), "script-bundle-")), entry = join(root, "engine.js");
  let child: Bun.Subprocess<"pipe", "pipe", "pipe"> | undefined;
  let client: ReturnType<typeof createClient> | undefined;
  try {
    const built = Bun.spawnSync([process.execPath, "--no-env-file", "scripts/BuildSidecar.ts", `apps/${HARNESS_NAME}-api/src/Sidecar.ts`, entry, "--script", "--minify"], { timeout: 30000, windowsHide: true });
    if (built.exitCode !== 0) throw new Error(built.stderr.toString());
    const manifest = JSON.parse(readFileSync(`${entry}.manifest.json`, "utf8")) as { runtime: { program: string; digest: string }; entry: { path: string; digest: string }; assets: { path: string; digest: string; bytes: number }[] };
    expect(manifest.assets).toHaveLength(1);
    for (const artifact of [manifest.entry, ...manifest.assets]) expect(swapDigest(join(root, artifact.path))).toBe(artifact.digest);
    expect(swapDigest(manifest.runtime.program)).toBe(manifest.runtime.digest);
    const env = { SystemRoot: process.env["SystemRoot"]!, AGENT_HARNESS_LAUNCH_TOKEN: "agha_launch_synthetic_bundle_6159" };
    child = Bun.spawn([manifest.runtime.program, "--no-install", "--no-env-file", entry, "--data", join(root, "data")], { cwd: root, env, stdin: "pipe", stdout: "pipe", stderr: "pipe" });
    const reader = child.stdout.getReader(); let pending = "", port = 0;
    try {
      await withTimeout(20, async () => {
        while (!port) {
          const chunk = await reader.read(); if (chunk.done) throw new Error(`script engine ended: ${await new Response(child!.stderr).text()}`);
          pending += new TextDecoder().decode(chunk.value); if (pending.length > 65536) throw new Error("script metadata exceeded bound");
          for (;;) { const at = pending.indexOf("\n"); if (at < 0) break; const line = pending.slice(0, at); pending = pending.slice(at + 1);
            try { const metadata = JSON.parse(line); if (metadata.event === "listening") port = metadata.port; } catch { /* Startup logs are private. */ }
          }
        }
      }, () => new Error("STALE: relocated script startup"));
    } finally { reader.releaseLock(); }
    client = createClient({ baseUrl: `http://127.0.0.1:${port}`, token: env.AGENT_HARNESS_LAUNCH_TOKEN });
    const created = await client.sessions.create({});
    expect((await client.sessions.get({ sessionId: created.session.id })).session.id).toBe(created.session.id);
    await client.close(); client = undefined;
    child.stdin.end(); expect(await withTimeout(10, () => child!.exited, () => new Error("STALE: script engine exit"))).toBe(0);
  } finally {
    await client?.close();
    if (child && child.exitCode === null) { child.kill(); await child.exited; }
    rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
}, 60000);
