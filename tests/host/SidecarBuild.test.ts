import { describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { createClient } from "@agent-harness/client-sdk";
import { HARNESS_NAME } from "@agent-harness/core/Identity";

import { DOCX, docx, para } from "../extractors/Fixtures";

// The compiled sidecar and the compiled CLI, end to end (docs/COMPILED_BUILD.md). It builds two 120 MB executables, so it runs only when
// asked: COMPILED_BUILD=1 bun test tests/host/SidecarBuild.test.ts. Every step has a limit; one that passes it prints STALE and is stopped.
const enabled = process.env["COMPILED_BUILD"] === "1";
const root = join(import.meta.dir, "../..");
const exeName = (name: string): string => (process.platform === "win32" ? `${name}.exe` : name);
const WORKER = join(root, "packages/plugin-extractors/src/Worker.ts");
const TOKEN = "agha_launch_sidecar_build_test";

const seconds = (since: number): number => Math.round((performance.now() - since) / 1000);

/** Run a command to its end, or kill it at the limit with a STALE line. */
async function step(name: string, cmd: string[], timeoutMs: number, env: Record<string, string> = {}, cwd: string = tmpdir()): Promise<{ code: number; out: string }> {
  const started = performance.now();
  const proc = Bun.spawn(cmd, { cwd, stdout: "pipe", stderr: "pipe", env: { ...process.env, ...env } });
  const timer = setTimeout(() => {
    console.log(`STALE: ${name}`);
    proc.kill();
  }, timeoutMs);
  const [out, err] = await Promise.all([new Response(proc.stdout).text(), new Response(proc.stderr).text()]);
  const code = await proc.exited;
  clearTimeout(timer);
  console.log(`${name}: exit ${code} in ${seconds(started)} s`);
  return { code, out: out + err };
}

const build = (name: string, entry: string, out: string) => step(name, [process.execPath, join(root, "scripts/BuildSidecar.ts"), join(root, entry), out, "--minify", "--worker", WORKER], 90_000);

describe.skipIf(!enabled)("compiled sidecar and CLI", () => {
  test("the sidecar serves a scripted turn and a docx through the SDK, and stops when its input closes", async () => {
    const dir = mkdtempSync(join(tmpdir(), "sidecar-build-"));
    const sidecar = join(dir, exeName("sidecar"));
    const cli = join(dir, exeName("agha"));
    const launch = (cmd: string[], cwd: string, env: Record<string, string>) => Bun.spawn(cmd, { cwd, stdin: "pipe", stdout: "pipe", stderr: "pipe", env: { ...process.env, ...env } });
    let child: ReturnType<typeof launch> | undefined;
    try {
      expect((await build("build sidecar", `apps/${HARNESS_NAME}-api/src/Sidecar.ts`, sidecar)).code).toBe(0);
      expect((await build("build cli", `apps/${HARNESS_NAME}-cli/src/bin.ts`, cli)).code).toBe(0);

      // the sidecar: launched as the app launches it (token in the environment, data folder, standard input open)
      const started = performance.now();
      child = launch([sidecar, "--data", join(dir, "data")], dir, { AGENT_HARNESS_LAUNCH_TOKEN: TOKEN });
      const reader = child.stdout.getReader();
      const stale = setTimeout(() => {
        console.log("STALE: sidecar start");
        child?.kill();
      }, 90_000);
      let seen = "";
      let url = "";
      while (url === "") {
        const { value, done } = await reader.read();
        if (done) break;
        seen += new TextDecoder().decode(value);
        const line = seen.split("\n").find((l) => l.includes('"listening"'));
        if (line !== undefined) url = (JSON.parse(line) as { url: string }).url;
      }
      clearTimeout(stale);
      expect(url).not.toBe("");
      console.log(`sidecar listening after ${seconds(started)} s`);

      expect((await (await fetch(`${url}/healthz`)).json()) as { status: string }).toMatchObject({ data: { status: "ok" } });
      const client = createClient({ baseUrl: url, token: TOKEN });
      const { session } = await client.sessions.create({ title: "compiled" });
      const turn = await client.turns.start({ sessionId: session.id, message: "What time is it?" });
      for await (const _event of client.turns.follow({ sessionId: session.id, turnId: turn.turn!.id })) {
        // read to feed.end
      }
      expect((await client.turns.get({ sessionId: session.id, turnId: turn.turn!.id })).turn.state).toBe("final_answer");

      const file = await client.files.attach({ sessionId: session.id, name: "note.docx" }, docx(para("read by the compiled worker")), { contentType: DOCX });
      const until = performance.now() + 60_000;
      let units = await client.files.units.read({ fileId: file.id });
      while (units.units.length === 0 && performance.now() < until) {
        await Bun.sleep(500);
        units = await client.files.units.read({ fileId: file.id });
      }
      if (units.units.length === 0) console.log("STALE: docx extraction");
      expect(units.units[0]?.text).toContain("read by the compiled worker");

      // standard input closing stops it
      await child.stdin.end();
      const exited = await Promise.race([child.exited, Bun.sleep(30_000).then(() => "STALE")]);
      if (exited === "STALE") console.log("STALE: sidecar stop");
      expect(exited).toBe(0);
      child = undefined;

      // the compiled CLI runs the engine in process: --local mounts the storage plugin from the module map (the old failure was "no storage plugin is mounted")
      const local = await step("cli --local", [cli, "--json", "config"], 90_000, {
        AGENT_HARNESS_LOCAL: "1",
        AGENT_HARNESS_PLUGINS: join(root, "config/plugins.consumer.yaml"),
      }, dir);
      expect(local.code).toBe(0);
      expect(JSON.parse(local.out)).toMatchObject({ storage: "mikro-libsql" });
    } finally {
      child?.kill();
      await Bun.sleep(300);
      try {
        rmSync(dir, { recursive: true, force: true });
      } catch {
        // the executables may still be held
      }
    }
  }, 480_000);
});
