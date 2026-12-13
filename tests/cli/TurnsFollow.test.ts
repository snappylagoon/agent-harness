import { describe, expect, test } from "bun:test";

import type { Script, StreamScript } from "@agent-harness/client-sdk/testing";

import { SERVER, cli, feed } from "./Support";

// follow, turns show --wait and wait exit codes, the confirm prompts of queue rm and feedback rm, and the local validation
// (the generic rows test cannot give a command input or a stream).

const turn = (id: string, state: string) => ({ id, state, depth: 1 });
const got = (state: string): Script => ({ "turns.get": { turn: turn("trn_1", state), messages: [], toolCalls: [] } });
const stream = (...events: Record<string, unknown>[]): StreamScript => ({ "turns.follow": events.map((e, i) => feed(i + 1, e)) });
// a stream that remembers the params the follow was opened with (a stream is not in `fake.calls`)
const spy = (seen: unknown[], ...events: Record<string, unknown>[]): StreamScript => ({
  "turns.follow": (params) => {
    seen.push(params);
    return (async function* () {
      for (const [i, e] of events.entries()) {
        yield feed(i + 1, e);
      }
    })();
  },
});
// no deltas: the answer arrives whole with its message
const answer = [{ kind: "message.appended", message: { id: "m1", role: "assistant", content: [{ kind: "text", text: "hello" }] } }, { kind: "turn.ended", state: "final_answer" }];

describe("turns follow", () => {
  test("streams the answer, resumes after a seq, and exits 0 on a final answer", async () => {
    const seen: unknown[] = [];
    const { code, out } = await cli(["turns", "follow", "ses_1", "trn_1", "--after", "4", "--no-deltas", ...SERVER], { script: got("final_answer"), streams: spy(seen, ...answer) });
    expect(code).toBe(0);
    expect(out).toContain("hello");
    expect(seen[0]).toMatchObject({ sessionId: "ses_1", turnId: "trn_1", after: "4", includeDeltas: false });
  });

  test("a turn that did not end in a final answer exits 9", async () => {
    const { code } = await cli(["turns", "follow", "ses_1", "trn_1", ...SERVER], { script: got("failed"), streams: stream({ kind: "turn.ended", state: "failed" }) });
    expect(code).toBe(9);
  });

  test("follow <session> picks the turn that has not ended", async () => {
    const script: Script = { "turns.list": { timeline: {}, items: [turn("trn_0", "final_answer"), turn("trn_1", "running")], nextCursor: null } };
    const seen: unknown[] = [];
    const { code } = await cli(["follow", "ses_1", ...SERVER], { script, streams: spy(seen, ...answer) });
    expect(code).toBe(0);
    expect(seen[0]).toMatchObject({ turnId: "trn_1" });
  });

  test("follow <session> with every turn ended is a usage error", async () => {
    const script: Script = { "turns.list": { timeline: {}, items: [turn("trn_0", "final_answer")], nextCursor: null } };
    const { code, err } = await cli(["follow", "ses_1", ...SERVER], { script });
    expect(code).toBe(2);
    expect(err).toContain("no turn in flight");
  });
});

describe("the exit code of an ended turn", () => {
  test.each([
    ["final_answer", 0],
    ["failed", 9],
    ["canceled", 9],
    ["exhausted", 9],
    ["timed_out", 9],
  ])("turns show --wait and turns wait on %s exit %i", async (state, expected) => {
    expect((await cli(["turns", "show", "ses_1", "trn_1", "--wait", ...SERVER], { script: got(state) })).code).toBe(expected);
    expect((await cli(["turns", "wait", "ses_1", "trn_1", ...SERVER], { script: got(state) })).code).toBe(expected);
  });
});

describe("declined confirm prompts make no call", () => {
  test.each([[["queue", "rm", "ses_1", "req_2"]], [["feedback", "rm", "ses_1", "trn_1"]], [["agents", "rm", "researcher"]], [["commands", "rm", "review"]], [["marketplace", "rm", "acme"]], [["sessions", "rm", "ses_1"]], [["profile", "rm", "old"]], [["prompts", "reset", "op_summarize"]], [["session-types", "settings", "restore", "chat", "2"]], [["sessions", "settings", "restore", "ses_1", "2"]]])("%j", async (argv) => {
    const { code, fake } = await cli([...argv, ...SERVER], { stdin: ["n"] });
    expect(code).toBe(2);
    expect(fake.calls).toEqual([]);
  });
});

describe("local validation and input", () => {
  test.each([
    [["feedback", "rate", "ses_1", "trn_1", "sideways"]],
    [["turns", "steer", "ses_1", "x", "--mode", "bogus"]],
    [["turns", "steer", "ses_1", "x", "--when-idle", "bogus"]],
  ])("%j is a usage error before any call", async (argv) => {
    const { code, fake } = await cli([...argv, ...SERVER]);
    expect(code).toBe(2);
    expect(fake.calls).toEqual([]);
  });

  test("queue edit reads the message from standard input and releases a lease with --release", async () => {
    const script: Script = { "turns.queue.edit.begin": { leaseId: "lse_1", request: {} }, "turns.queue.edit.commit": { request: { id: "req_2" }, turn: null }, "turns.queue.edit.cancel": { released: true, turn: null } };
    const piped = await cli(["queue", "edit", "ses_1", "req_2", "-", ...SERVER], { script, stdin: ["new text"] });
    expect(piped.fake.calls[1]).toMatchObject({ method: "turns.queue.edit.commit", params: { lease_id: "lse_1", message: "new text" } });
    const released = await cli(["queue", "edit", "ses_1", "req_2", "--release", "lse_1", ...SERVER], { script });
    expect(released.fake.calls).toHaveLength(1);
    expect(released.fake.calls[0]).toMatchObject({ method: "turns.queue.edit.cancel", params: { lease_id: "lse_1" } });
  });
});
