import { afterAll, beforeAll, describe, expect, test } from "bun:test";

import { HarnessAvailability, HarnessId } from "@agent-harness/core";
import { HarnessProbe, type ProbeSpawn } from "@agent-harness/harnesses";
import { HARNESS_PREFIX, METHODS } from "@agent-harness/protocol";

import { call, cleanup, startServer } from "./Support";
import type { Running } from "./Support";

// `harnesses.status` over a real server with a probe that has no real executables: claude_code is ready, codex is signed out, the rest are missing.

const H = `${HARNESS_PREFIX}/harnesses`;
const spawned: string[][] = [];
const spawn: ProbeSpawn = async (argv) => {
  spawned.push([...argv]);
  const isAuth = argv.some((part) => part === "status" || part === "login");
  const codex = argv[0]!.includes("codex");
  return { exitCode: isAuth && codex ? 1 : 0, stdout: codex ? "codex-cli 0.200.0" : "claude 2.1.3 (Claude Code)", stderr: "", timedOut: false };
};
const resolve = (descriptor: { readonly id: string; readonly executable: string }): string | null => (descriptor.id === HarnessId.ClaudeCode || descriptor.id === HarnessId.Codex ? descriptor.executable : null);

let server: Running;

beforeAll(async () => {
  server = await startServer({ harnesses: { probe: new HarnessProbe({ resolve: resolve as never, spawn }) } });
}, 60_000);
afterAll(cleanup);

describe("harnesses.status over REST", () => {
  test("the first call probes and every row answers the schema", async () => {
    const ran = await call(server, "GET", H);
    expect(ran.status).toBe(200);
    expect(METHODS["harnesses.status"].result.safeParse(ran.json.data).success).toBe(true);
    const states = Object.fromEntries(ran.json.data.harnesses.map((row: { harness_id: string; state: string }) => [row.harness_id, row.state]));
    expect(states).toEqual({
      [HarnessId.ClaudeCode]: HarnessAvailability.Ready,
      [HarnessId.Codex]: HarnessAvailability.SignedOut,
      [HarnessId.Grok]: HarnessAvailability.Missing,
      [HarnessId.Antigravity]: HarnessAvailability.Missing,
    });
  });

  test("a row says what the person can do", async () => {
    const rows = (await call(server, "GET", H)).json.data.harnesses;
    const by = (id: string) => rows.find((row: { harness_id: string }) => row.harness_id === id);
    expect(by(HarnessId.ClaudeCode)).toMatchObject({ can_start: true, can_sign_in: false, can_install: false, version: "2.1.3", probe_id: 1 });
    expect(by(HarnessId.Codex)).toMatchObject({ can_start: false, can_sign_in: true, can_install: false });
    expect(by(HarnessId.Grok)).toMatchObject({ can_start: false, can_sign_in: false, can_install: true, version: null });
    expect(typeof by(HarnessId.Grok).login_command).toBe("string");
  });

  test("a later call answers the cache; refresh probes again", async () => {
    const before = spawned.length;
    expect((await call(server, "GET", H)).json.data.harnesses[0].probe_id).toBe(1);
    expect(spawned.length).toBe(before);
    const refreshed = await call(server, "GET", `${H}?refresh=true&harness_id=claude_code`);
    expect(refreshed.json.data.harnesses).toHaveLength(1);
    expect(refreshed.json.data.harnesses[0]).toMatchObject({ harness_id: HarnessId.ClaudeCode, probe_id: 2 });
    expect(spawned.length).toBeGreaterThan(before);
  });

  test("an unknown harness id is invalid_params", async () => {
    const ran = await call(server, "GET", `${H}?harness_id=nope`);
    expect([ran.status, ran.json.error.code]).toEqual([400, "invalid_params"]);
  });
});

describe("harnesses.models over REST", () => {
  const M = `${H}/models`;

  test("a ready harness lists its models, a signed out one is empty, and every row answers the schema", async () => {
    const ran = await call(server, "GET", M);
    expect(ran.status).toBe(200);
    expect(METHODS["harnesses.models"].result.safeParse(ran.json.data).success).toBe(true);
    const by = (id: string) => ran.json.data.harnesses.find((row: { harness_id: string }) => row.harness_id === id);
    expect(by(HarnessId.ClaudeCode).models.map((m: { id: string }) => m.id)).toContain("sonnet");
    expect(by(HarnessId.ClaudeCode)).toMatchObject({ state: "ready", source: "descriptor" });
    expect(by(HarnessId.Codex)).toMatchObject({ state: "signed_out", models: [] });
  });

  test("harness_id limits the answer to one harness", async () => {
    const one = await call(server, "GET", `${M}?harness_id=codex`);
    expect(one.json.data.harnesses).toHaveLength(1);
  });
});
