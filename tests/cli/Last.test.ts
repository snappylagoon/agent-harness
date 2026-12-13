import { afterAll, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { SERVER, cli } from "./Support";
import { session } from "./rows/Row";

const dir = mkdtempSync(join(tmpdir(), "agha-last-"));
afterAll(() => rmSync(dir, { recursive: true, force: true }));
// a fresh folder per test: the last-id file lives next to the config file
let count = 0;
const folder = (): string => join(dir, `c${(count += 1)}`);
const env = (): { AGENT_HARNESS_CONFIG: string } => {
  const home = folder();
  mkdirSync(home);
  return { AGENT_HARNESS_CONFIG: join(home, "config.json") };
};
const paramsOf = (fake: { readonly calls: readonly { readonly method: string; readonly params: Record<string, unknown> }[] }, method: string) => fake.calls.find((c) => c.method === method)?.params;

const created = { "sessions.create": { session: { ...session, id: "ses_new" }, timeline: { id: "tl_1" }, created: true } };
const got = { "sessions.get": { session, head: null, turnCount: 0 } };
const turn = { "turns.get": { turn: { id: "trn_3", sessionId: "ses_7", depth: 1, state: "final_answer", stepsCount: 1, toolCallsCount: 0, inputTokens: 1, outputTokens: 1, costUsd: "0", startedAt: "2026-12-02T09:00:00.000Z", endedAt: null, causeMessage: null }, messages: [], toolCalls: [] } };

describe("@last", () => {
  test("a created session is what @last means next", async () => {
    const e = env();
    expect((await cli(["sessions", "new", ...SERVER], { env: e, script: created })).code).toBe(0);
    const shown = await cli(["sessions", "show", "@last", ...SERVER], { env: e, script: got });
    expect(shown.code).toBe(0);
    expect(paramsOf(shown.fake, "sessions.get")).toEqual({ session_id: "ses_new" });
  });

  test("a session and a turn named on the command line are remembered", async () => {
    const e = env();
    await cli(["turns", "show", "ses_7", "trn_3", ...SERVER], { env: e, script: turn });
    const next = await cli(["turns", "show", "@last", "@last-turn", ...SERVER], { env: e, script: turn });
    expect(paramsOf(next.fake, "turns.get")).toMatchObject({ session_id: "ses_7", turn_id: "trn_3" });
  });

  test.each([
    ["@last", "no session is stored"],
    ["@last-turn", "no turn is stored"],
  ] as const)("%s with nothing stored is a usage error", async (word, message) => {
    const { code, err } = await cli(["sessions", "show", word, ...SERVER], { env: env() });
    expect(code).toBe(2);
    expect(err).toContain(message);
  });

  test("the file is per profile and sits next to the config file", async () => {
    const e = env();
    await cli(["sessions", "show", "ses_1", "--profile", "work", ...SERVER], { env: e, script: got });
    expect(JSON.parse(readFileSync(join(e.AGENT_HARNESS_CONFIG, "..", "last-work.json"), "utf8"))).toEqual({ session: "ses_1" });
  });
});
