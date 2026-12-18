import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { AiErrorCode, HarnessAvailability, HarnessId, type AiCaller } from "@agent-harness/core";
import { EventType } from "@agent-harness/event-bus";
import { AvailabilityEventKind, HarnessProbe, type ProbeSpawn } from "@agent-harness/harnesses";
import { FakePtyDriver } from "@agent-harness/host";
import { HARNESS_PREFIX, METHODS } from "@agent-harness/protocol";
import { OwnerOnly } from "@agent-harness/sessions/Access";

import { call, cleanup, startServer } from "./Support";
import type { Running } from "./Support";

// `harnesses.sign_in` over a real server, a scripted pty and a probe with a fake spawn: the login terminal, the re-probe when it ends, the
// event on the bus, and the refusals. The tests run in order: codex and claude_code start signed out, grok is missing, antigravity has no login command.

const H = `${HARNESS_PREFIX}/harnesses`;
const temp = mkdtempSync(join(tmpdir(), "api-signin-"));
const driver = new FakePtyDriver();
const signedIn = new Map<string, boolean>();
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

class Operators extends OwnerOnly {
  override canConfigureTypes(caller: AiCaller): boolean {
    return caller.id === "ann";
  }
}

const spawn: ProbeSpawn = async (argv) => {
  const exe = argv[0]!;
  const isAuth = argv.some((part) => part === "status");
  return { exitCode: isAuth && signedIn.get(exe) !== true ? 1 : 0, stdout: exe === "codex" ? "codex-cli 0.200.0" : "claude 2.1.3 (Claude Code)", stderr: "", timedOut: false };
};
const resolve = (descriptor: { readonly id: string; readonly executable: string }): string | null => (descriptor.id === HarnessId.Grok ? null : descriptor.executable);

let running: Running;
beforeAll(async () => {
  running = await startServer({
    workspaces: join(temp, "ws"),
    access: new Operators(),
    harnesses: { probe: new HarnessProbe({ resolve: resolve as never, spawn }) },
    terminals: { enabled: true, driver, registry: { coalesceMs: 1, env: () => ({ PATH: "/bin" }) }, probe: { platform: "linux", env: { SHELL: "/bin/bash" }, which: () => null, exists: (path: string) => path === "/bin/bash", wslDistros: () => [] } },
  });
}, 60_000);
afterAll(async () => {
  await cleanup();
  rmSync(temp, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
});

const signIn = (id: string, token?: string) => call(running, "POST", `${H}/${id}/sign_in`, token === undefined ? {} : { token });
const changes = async (id: string) => {
  const page = await (await running.host.bus()).read([EventType.HarnessAvailabilityChanged], 0, 100);
  return page.events.filter((entry) => entry.data["harness_id"] === id).map((entry) => [entry.data["previous_state"], entry.data["state"]]);
};
async function until(test: () => Promise<boolean>): Promise<void> {
  for (let waited = 0; waited < 5000; waited += 20) {
    if (await test()) {
      return;
    }
    await sleep(20);
  }
  throw new Error("STALE: the condition did not come true in 5 seconds");
}

describe("harnesses.sign_in", () => {
  test("a signed out harness opens one login terminal; a second call answers it; its end makes the harness ready and publishes one event", async () => {
    const first = await signIn(HarnessId.Codex);
    expect(first.status).toBe(200);
    expect(METHODS["harnesses.sign_in"].result.safeParse(first.json.data).success).toBe(true);
    expect(first.json.data).toMatchObject({ harness_id: "codex", command: "codex login" });
    expect(driver.last.typed).toBe("codex login; exit\r");
    expect((await signIn(HarnessId.Codex)).json.data.terminal_id).toBe(first.json.data.terminal_id);
    expect(driver.spawned).toHaveLength(1);

    signedIn.set("codex", true);
    driver.last.end(0);
    await until(async () => (await changes("codex")).length === 2);
    expect(await changes("codex")).toEqual([[null, HarnessAvailability.SignedOut], [HarnessAvailability.SignedOut, HarnessAvailability.Ready]]);
    const row = (await call(running, "GET", `${H}?harness_id=codex`)).json.data.harnesses[0];
    expect(row).toMatchObject({ state: HarnessAvailability.Ready, can_sign_in: false });
  });

  test("a login terminal that is closed while the harness is still signed out publishes nothing and the button stays", async () => {
    const opened = await signIn(HarnessId.ClaudeCode);
    expect(opened.status).toBe(200);
    expect(await running.host.closeTerminal({ caller: { id: "ann" } as AiCaller, id: opened.json.data.terminal_id })).toEqual({ closed: true });
    await until(async () => (await call(running, "GET", `${H}?harness_id=claude_code`)).json.data.harnesses[0].probe_id === 2);
    await sleep(50);
    expect(await changes("claude_code")).toEqual([[null, HarnessAvailability.SignedOut]]);
    expect((await call(running, "GET", `${H}?harness_id=claude_code`)).json.data.harnesses[0]).toMatchObject({ state: HarnessAvailability.SignedOut, can_sign_in: true });
    expect((await signIn(HarnessId.ClaudeCode)).status).toBe(200);
  });

  test.each([
    { name: "a ready harness", harness: HarnessId.Codex, token: undefined, status: 409, code: AiErrorCode.HarnessNotSignedOut },
    { name: "a missing harness", harness: HarnessId.Grok, token: undefined, status: 409, code: AiErrorCode.HarnessNotSignedOut },
    { name: "a missing antigravity harness", harness: HarnessId.Antigravity, token: undefined, status: 409, code: AiErrorCode.HarnessNotSignedOut },
    { name: "a caller who is not an operator", harness: HarnessId.ClaudeCode, token: "agha_bob_secret", status: 403, code: "session_forbidden" },
    { name: "a token without terminals:run", harness: HarnessId.ClaudeCode, token: "agha_reader_secret", status: 403, code: "forbidden_scope" },
  ])("$name is refused with $code", async ({ harness, token, status, code }) => {
    const ran = await signIn(harness, token);
    expect([ran.status, ran.json.error.code]).toEqual([status, code]);
  });

  test.each([
    { name: "a ready harness", harness: HarnessId.Codex, token: undefined, status: 409, code: AiErrorCode.HarnessNotInstallable },
    { name: "a harness with no CLI install command", harness: HarnessId.Antigravity, token: undefined, status: 422, code: AiErrorCode.HarnessNoInstallCommand },
    { name: "a caller who is not an operator", harness: HarnessId.Codex, token: "agha_bob_secret", status: 403, code: "session_forbidden" },
    { name: "a token without terminals:run", harness: HarnessId.Codex, token: "agha_reader_secret", status: 403, code: "forbidden_scope" },
  ])("harnesses.install: $name is refused with $code", async ({ harness, token, status, code }) => {
    const ran = await call(running, "POST", `${H}/${harness}/install`, { ...(token === undefined ? {} : { token }) });
    expect([ran.status, ran.json.error.code]).toEqual([status, code]);
  });
});

describe("a stale probe", () => {
  test("a result older than the newest applied probe is ignored", async () => {
    let release: () => void = () => undefined;
    const gate = new Promise<void>((done) => (release = done));
    let calls = 0;
    // calls 1-2: the first probe (signed out); call 3: the old probe's version check, held; 4-5: the newer probe (ready); 6: the old probe's auth check, signed out
    const fake: ProbeSpawn = async (argv) => {
      const n = ++calls;
      if (n === 3) {
        await gate;
      }
      return { exitCode: argv.includes("status") && (n === 2 || n === 6) ? 1 : 0, stdout: "claude 2.1.3", stderr: "", timedOut: false };
    };
    const probe = new HarnessProbe({ resolve: ((d: { executable: string }) => d.executable) as never, spawn: fake });
    expect(await probe.probe(HarnessId.ClaudeCode)).toMatchObject({ kind: HarnessAvailability.SignedOut, probeId: 1 });
    const old = probe.probe(HarnessId.ClaudeCode, {}, AvailabilityEventKind.LoginFinished);
    expect(await probe.probe(HarnessId.ClaudeCode)).toMatchObject({ kind: HarnessAvailability.Ready, probeId: 3 });
    release();
    expect(await old).toMatchObject({ kind: HarnessAvailability.Ready, probeId: 3 });
  });
});
