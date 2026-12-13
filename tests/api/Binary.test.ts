import { afterEach, describe, expect, test } from "bun:test";
import { HARNESS_PREFIX } from "@agent-harness/protocol";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

import { SHUTDOWN_PATH } from "@agent-harness/api";

import { bearer } from "./Support";

// The API program as a parent process runs it (the desktop shell): a launch token in the environment, one JSON line on
// standard output, and a stop that does not rely on a signal (there is none on Windows).

const ROOT = join(import.meta.dir, "..", "..");
const BIN = join(dirname(Bun.resolveSync("@agent-harness/api", ROOT)), "bin.ts");
const TOKEN = "agha_launch_0123456789abcdefghijklmnopqrstuvwxyzABCDEFG";
const children: ReturnType<typeof Bun.spawn>[] = [];
const dirs: string[] = [];

function plugins(): string {
  const dir = mkdtempSync(join(tmpdir(), "api-bin-"));
  dirs.push(dir);
  const slash = dir.replaceAll("\\", "/");
  writeFileSync(
    join(dir, "plugins.yaml"),
    `plugins:
  - { id: clock, module: "@agent-harness/plugin-clock/System" }
  - { id: storage, module: "@agent-harness/plugin-storage/Storage", options: { url: "libsql:${slash}/api.db" } }
  - { id: models, module: "@agent-harness/plugin-models/Inline" }
  - { id: fake, module: "@agent-harness/plugin-providers/Fake", options: { replies: ["hi"] } }
  - { id: own, module: "@agent-harness/plugin-harnesses/AgentHarness" }
  - { id: router, module: "@agent-harness/plugin-harnesses/Router" }
`,
  );
  return join(dir, "plugins.yaml");
}

/** Start the program and wait, for at most 30 s, for the line that says where it listens. */
async function launch(...extra: string[]): Promise<{ proc: ReturnType<typeof Bun.spawn>; url: string }> {
  const proc = Bun.spawn(["bun", BIN, "--plugins", plugins(), "--agent-model", "fake:scripted", ...extra], {
    cwd: ROOT,
    env: { ...process.env, AGENT_HARNESS_LAUNCH_TOKEN: TOKEN },
    stdin: "pipe",
    stdout: "pipe",
    stderr: "ignore",
  });
  children.push(proc);
  const reader = (proc.stdout as ReadableStream<Uint8Array>).getReader();
  const until = Date.now() + 30_000;
  let text = "";
  while (!text.includes("\n")) {
    if (Date.now() > until) {
      throw new Error("STALE: the server printed no listening line");
    }
    const { done, value } = await reader.read();
    if (done) {
      throw new Error(`the server exited before it listened: ${text}`);
    }
    text += new TextDecoder().decode(value);
  }
  const line = JSON.parse(text.split("\n")[0]!) as { event: string; url: string };
  expect(line.event).toBe("listening");
  return { proc, url: line.url };
}

const exited = (proc: ReturnType<typeof Bun.spawn>): Promise<number> =>
  Promise.race([proc.exited, new Promise<number>((_resolve, reject) => setTimeout(() => reject(new Error("STALE: the server did not exit")), 15_000))]);

afterEach(() => {
  for (const child of children.splice(0)) {
    child.kill();
  }
  for (const dir of dirs.splice(0)) {
    try {
      rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
    } catch {
      // held by the OS for a moment: a temp folder
    }
  }
}, 30_000);

describe("the API program", () => {
  test("listens on loopback, knows the launch token, and stops on the shutdown route", async () => {
    const { proc, url } = await launch();
    expect(new URL(url).hostname).toBe("127.0.0.1");
    expect((await fetch(`${url}/healthz`)).status).toBe(200);
    expect((await fetch(`${url}${HARNESS_PREFIX}/whoami`)).status).toBe(401);
    const who = (await (await fetch(`${url}${HARNESS_PREFIX}/whoami`, { headers: bearer(TOKEN) })).json()) as any;
    expect(who.data).toMatchObject({ caller: { id: "launch" }, tenant: "default" });
    expect((await fetch(`${url}${SHUTDOWN_PATH}`, { method: "POST", headers: bearer(TOKEN) })).status).toBe(202);
    expect(await exited(proc)).toBe(0);
  }, 60_000);

  test("stops when its standard input closes", async () => {
    const { proc } = await launch("--exit-on-stdin-close");
    (proc.stdin as { end(): void }).end();
    expect(await exited(proc)).toBe(0);
  }, 60_000);
});
