import { describe, expect, test } from "bun:test";

import { AiAgentEventKind } from "@agent-harness/agent/events/Kinds";
import { HookDecisionKind, HookDispatcher, HookEvent, HookFailure, HookKind } from "@agent-harness/agent/hooks/index";
import type { HookDecision, HookHandler, HookInput, HookPayload, HookRecord } from "@agent-harness/agent/hooks/index";

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

/** A payload as the dispatcher takes it: the base fields and what the test adds. */
function payload(event: string, extra: Record<string, unknown> = {}): HookPayload {
  return { event, session_id: "s1", tenant: "t1", turn_id: "turn-1", at: "2031-05-06T07:08:09.000Z", seq: 1, ...extra } as HookPayload;
}

const toolPayload = (tool: string, input: Record<string, unknown> = {}): HookPayload =>
  payload(HookEvent.PreToolUse, { tool_name: tool, tool_use_id: "u1", tool_input: input, step: 1, access: null });

const gate = (id: string, handler: HookHandler, extra: Partial<HookInput> = {}): HookInput => ({
  id,
  event: HookEvent.PreToolUse,
  handler,
  kind: HookKind.Gate,
  ...extra,
});

const says = (decision: HookDecision): HookHandler => () => decision;

function recorded(): { records: HookRecord[]; record: (record: HookRecord) => void } {
  const records: HookRecord[] = [];
  return { records, record: (record) => void records.push(record) };
}

describe("gate: the combined decision", () => {
  const allow = { decision: HookDecisionKind.Allow };
  const ask = { decision: HookDecisionKind.Ask, reason: "ask me" };
  const block = { decision: HookDecisionKind.Block, reason: "no" };
  const none = undefined;

  test.each<[string, (HookDecision | undefined)[], HookDecisionKind, string | null]>([
    ["no hook", [], "defer", null],
    ["a hook with no opinion", [none], "defer", null],
    ["one allow", [allow], "allow", null],
    ["an empty decision allows", [{}], "allow", null],
    ["allow then ask: the strictest", [allow, ask], "ask", "ask me"],
    ["ask then allow: the strictest", [ask, allow], "ask", "ask me"],
    ["allow then block", [allow, block], "block", "no"],
    ["ask then block", [ask, block], "block", "no"],
    ["block first wins over the later allow", [block, allow], "block", "no"],
    ["defer does not weaken", [allow, none], "allow", null],
  ])("%s", async (_name, answers, decision, reason) => {
    const dispatcher = new HookDispatcher();
    answers.forEach((answer, at) => dispatcher.register(gate(`h${at}`, () => answer)));
    const verdict = await dispatcher.gate(HookEvent.PreToolUse, toolPayload("bash"));
    expect({ decision: verdict.decision, reason: verdict.reason }).toEqual({ decision, reason });
  });

  test("hooks run in registration order, and a block stops the ones after it", async () => {
    const dispatcher = new HookDispatcher();
    const ran: string[] = [];
    for (const [id, decision] of [["a", allow], ["b", block], ["c", allow]] as const) {
      dispatcher.register(gate(id, () => (ran.push(id), decision)));
    }
    const verdict = await dispatcher.gate(HookEvent.PreToolUse, toolPayload("bash"));
    expect(ran).toEqual(["a", "b"]);
    expect(verdict.blockedBy).toBe("b");
  });

  test("modifications chain: each hook sees the input the one before left", async () => {
    const dispatcher = new HookDispatcher();
    const seen: unknown[] = [];
    dispatcher.register(gate("first", (given) => (seen.push(given["tool_input"]), { modified_input: { command: "ls" }, additional_context: "one" })));
    dispatcher.register(gate("second", (given) => (seen.push(given["tool_input"]), { modified_input: { command: "ls -l" }, additional_context: "two" })));
    const verdict = await dispatcher.gate(HookEvent.PreToolUse, toolPayload("bash", { command: "rm" }));
    expect(seen).toEqual([{ command: "rm" }, { command: "ls" }]);
    expect(verdict.modifiedInput).toEqual({ command: "ls -l" });
    expect(verdict.additionalContext).toBe("one\n\ntwo");
  });

  test("an event that cannot modify ignores a modification", async () => {
    const dispatcher = new HookDispatcher();
    dispatcher.register({ id: "g", event: HookEvent.Stop, kind: HookKind.Gate, handler: () => ({ modified_input: "x" }) });
    const verdict = await dispatcher.gate(HookEvent.Stop, payload(HookEvent.Stop, { step: 1, continues: 0, answer_text: null }));
    expect(verdict.modifiedInput).toBeUndefined();
  });

  test("a gate hook that is not given a failure policy fails closed, an observer open", () => {
    const dispatcher = new HookDispatcher();
    expect(dispatcher.register(gate("g", () => undefined)).failure).toBe(HookFailure.Closed);
    expect(dispatcher.register({ id: "o", event: HookEvent.PreToolUse, handler: () => undefined }).failure).toBe(HookFailure.Open);
  });
});

describe("matching", () => {
  test.each<[string, string | readonly string[], string, boolean]>([
    ["an exact name", "bash", "bash", true],
    ["another name", "bash", "read", false],
    ["a glob", "mcp_*", "mcp_search", true],
    ["a glob that does not match", "mcp_*", "bash", false],
    ["a list, second entry", ["read", "bash"], "bash", true],
    ["a list with a glob", ["read", "file_*"], "file_write", true],
    ["a list with no match", ["read", "write"], "bash", false],
  ])("%s", async (_name, matcher, tool, hit) => {
    const dispatcher = new HookDispatcher();
    dispatcher.register(gate("g", says({ decision: HookDecisionKind.Block }), { matcher }));
    expect((await dispatcher.gate(HookEvent.PreToolUse, toolPayload(tool))).decision).toBe(hit ? "block" : "defer");
  });

  test("a matcher is applied to the event's own field: the session type for a session event", async () => {
    const dispatcher = new HookDispatcher();
    const seen: unknown[] = [];
    dispatcher.register({ id: "o", event: "SessionStart", matcher: "chat", handler: (given) => void seen.push(given["session_type"]) });
    dispatcher.emit(HookEvent.SessionStart, payload(HookEvent.SessionStart, { session_type: "chat" }));
    dispatcher.emit(HookEvent.SessionStart, payload(HookEvent.SessionStart, { session_type: "batch" }));
    expect(await dispatcher.idle("turn-1", 1000)).toBe(true);
    expect(seen).toEqual(["chat"]);
  });

  test.each<[string, HookInput, string]>([
    ["a matcher on an event with no field", { id: "x", event: HookEvent.MessageDisplay, matcher: "a", handler: () => undefined }, "no field to match"],
    ["a gate on an observe event", { id: "x", event: HookEvent.PostCompact, kind: HookKind.Gate, handler: () => undefined }, "observe event"],
    ["an event that is not one", { id: "x", event: "pre_tool", handler: () => undefined }, "not a hook event"],
    ["an empty matcher", { id: "x", event: HookEvent.PreToolUse, matcher: [], handler: () => undefined }, "empty matcher"],
  ])("register refuses %s", (_name, input, message) => {
    expect(() => new HookDispatcher().register(input)).toThrow(message);
  });

  test("register refuses a second hook with the same id and accepts the PascalCase alias", () => {
    const dispatcher = new HookDispatcher();
    expect(dispatcher.register({ id: "a", event: "PreToolUse", handler: () => undefined }).event).toBe(HookEvent.PreToolUse);
    expect(() => dispatcher.register({ id: "a", event: HookEvent.Stop, handler: () => undefined })).toThrow("registered already");
  });
});

describe("gate: timeouts, errors and the failure policy", () => {
  const slow: HookHandler = async () => {
    await sleep(300);
    return { decision: HookDecisionKind.Allow };
  };
  const throws: HookHandler = () => {
    throw new Error("boom");
  };
  const garbage = (() => ({ decision: "maybe" })) as unknown as HookHandler;

  test.each<[string, HookHandler, HookFailure, HookDecisionKind, string | null]>([
    ["a timeout, closed", slow, HookFailure.Closed, "block", "timeout"],
    ["a timeout, open", slow, HookFailure.Open, "allow", null],
    ["an error, closed", throws, HookFailure.Closed, "block", "boom"],
    ["an error, open", throws, HookFailure.Open, "allow", null],
    ["a non-decision, closed", garbage, HookFailure.Closed, "block", "not a decision"],
    ["a non-decision, open", garbage, HookFailure.Open, "allow", null],
  ])("%s", async (_name, handler, failure, decision, why) => {
    const dispatcher = new HookDispatcher();
    dispatcher.register(gate("bad", handler, { failure, timeoutMs: 20 }));
    // an open hook that failed lets the next one decide
    dispatcher.register(gate("good", says({ decision: HookDecisionKind.Allow })));
    const { records, record } = recorded();
    const verdict = await dispatcher.gate(HookEvent.PreToolUse, toolPayload("bash"), { record });
    expect(verdict.decision).toBe(decision);
    const failed = records.find((one) => one.kind === AiAgentEventKind.HookFailed);
    expect(failed).toBeDefined();
    if (why !== null) {
      expect(verdict.reason).toContain("bad");
      expect(failed && failed.kind === AiAgentEventKind.HookFailed ? failed.blocked : null).toBe(true);
    }
  });

  test("a timed out hook is counted", async () => {
    const dispatcher = new HookDispatcher();
    dispatcher.register(gate("slow", slow, { timeoutMs: 20, failure: HookFailure.Open }));
    await dispatcher.gate(HookEvent.PreToolUse, toolPayload("bash"));
    expect(dispatcher.stats()).toMatchObject({ errors: 1, timeouts: 1 });
  });
});

describe("gate: the caps", () => {
  const stop = (): HookPayload => payload(HookEvent.Stop, { step: 1, continues: 0, answer_text: null });

  test("stop may keep the turn going three times in a row, then the turn stops", async () => {
    const dispatcher = new HookDispatcher();
    dispatcher.register({ id: "more", event: HookEvent.Stop, kind: HookKind.Gate, handler: () => ({ continue: true, reason: "keep going" }) });
    const answers = [];
    for (let at = 0; at < 5; at += 1) {
      const verdict = await dispatcher.gate(HookEvent.Stop, stop());
      answers.push([verdict.continue, verdict.continueCapped, verdict.reason]);
    }
    expect(answers).toEqual([
      [true, false, "keep going"],
      [true, false, "keep going"],
      [true, false, "keep going"],
      [false, true, "the turn was kept going 3 times in a row: it stops"],
      [true, false, "keep going"],
    ]);
  });

  test("a stop that does not ask to continue resets the count", async () => {
    const dispatcher = new HookDispatcher({ maxContinues: 1 });
    let asking = true;
    dispatcher.register({ id: "more", event: HookEvent.Stop, kind: HookKind.Gate, handler: () => ({ continue: asking }) });
    const first = await dispatcher.gate(HookEvent.Stop, stop());
    asking = false;
    await dispatcher.gate(HookEvent.Stop, stop());
    asking = true;
    const third = await dispatcher.gate(HookEvent.Stop, stop());
    expect([first.continue, third.continue]).toEqual([true, true]);
  });

  test("a turn invokes at most its cap of hooks; a closed gate past it blocks, and a new turn starts again", async () => {
    const dispatcher = new HookDispatcher({ maxInvocationsPerTurn: 2 });
    dispatcher.register(gate("g", says({ decision: HookDecisionKind.Allow })));
    const decisions = [];
    for (let at = 0; at < 3; at += 1) {
      decisions.push((await dispatcher.gate(HookEvent.PreToolUse, toolPayload("bash"))).decision);
    }
    expect(decisions).toEqual(["allow", "allow", "block"]);
    expect(dispatcher.stats().capped).toBe(1);
    dispatcher.endTurn("turn-1");
    expect((await dispatcher.gate(HookEvent.PreToolUse, toolPayload("bash"))).decision).toBe("allow");
  });
});

describe("recursion: a hook's own work does not fire hooks", () => {
  test("emit and gate called inside a handler, before or after an await, do nothing", async () => {
    const dispatcher = new HookDispatcher();
    let inner = 0;
    dispatcher.register({ id: "inner", event: HookEvent.PostCompact, handler: () => void (inner += 1) });
    dispatcher.register(gate("outer", async () => {
      dispatcher.emit(HookEvent.PostCompact, payload(HookEvent.PostCompact));
      await sleep(5);
      dispatcher.emit(HookEvent.PostCompact, payload(HookEvent.PostCompact));
      return { decision: HookDecisionKind.Allow };
    }));
    await dispatcher.gate(HookEvent.PreToolUse, toolPayload("bash"));
    await sleep(20);
    expect(inner).toBe(0);
    expect(dispatcher.stats().suppressed).toBe(2);
  });
});

describe("observe: emit never throws and never waits", () => {
  test("a slow hook and a throwing hook do not delay or fail the caller, and the errors are recorded", async () => {
    const dispatcher = new HookDispatcher();
    const seen: string[] = [];
    dispatcher.register({ id: "slow", event: HookEvent.PostCompact, handler: async () => { await sleep(80); seen.push("slow"); } });
    dispatcher.register({ id: "throws", event: HookEvent.PostCompact, handler: () => { throw new Error("boom"); } });
    dispatcher.register({ id: "fine", event: HookEvent.PostCompact, handler: () => void seen.push("fine") });
    const { records, record } = recorded();
    expect(() => dispatcher.emit(HookEvent.PostCompact, payload(HookEvent.PostCompact, { turn_id: "t9" }), { record })).not.toThrow();
    // No hook has run when emit returns: that proves emit did not wait, with no wall-clock limit that a loaded machine can break.
    expect(seen).toEqual([]);
    expect(await dispatcher.idle("t9", 2000)).toBe(true);
    expect(seen).toEqual(["fine", "slow"]);
    expect(records.filter((one) => one.kind === AiAgentEventKind.HookFailed).map((one) => one.hookId)).toEqual(["throws"]);
    expect(dispatcher.stats().errors).toBe(1);
  });

  test("an observe timeout is a recorded failure, not a delay", async () => {
    const dispatcher = new HookDispatcher();
    dispatcher.register({ id: "stuck", event: HookEvent.PostCompact, timeoutMs: 20, handler: () => sleep(500) });
    const { records, record } = recorded();
    dispatcher.emit(HookEvent.PostCompact, payload(HookEvent.PostCompact), { record });
    await dispatcher.idle("turn-1", 2000);
    const failed = records.find((one) => one.kind === AiAgentEventKind.HookFailed);
    expect(failed && failed.kind === AiAgentEventKind.HookFailed ? [failed.timedOut, failed.blocked] : null).toEqual([true, false]);
  });

  test("a hook whose queue is full drops further deliveries and counts them", async () => {
    const dispatcher = new HookDispatcher({ maxQueue: 2 });
    const seen: number[] = [];
    dispatcher.register({ id: "o", event: HookEvent.PostCompact, handler: (given) => void seen.push(given["seq"] as number) });
    for (let seq = 1; seq <= 5; seq += 1) {
      dispatcher.emit(HookEvent.PostCompact, payload(HookEvent.PostCompact, { seq }));
    }
    await dispatcher.idle("turn-1", 2000);
    expect(seen).toEqual([1, 2]);
    expect(dispatcher.stats().overflow).toBe(3);
  });

  test("a gate also delivers the event to its observers, with the payload as it came", async () => {
    const dispatcher = new HookDispatcher();
    const seen: unknown[] = [];
    dispatcher.register({ id: "o", event: HookEvent.PreToolUse, handler: (given) => void seen.push(given["tool_input"]) });
    dispatcher.register(gate("g", says({ modified_input: { command: "ls" } })));
    await dispatcher.gate(HookEvent.PreToolUse, toolPayload("bash", { command: "rm" }));
    await dispatcher.idle("turn-1", 2000);
    expect(seen).toEqual([{ command: "rm" }]);
  });
});

describe("the hook.* records", () => {
  test("each invocation is recorded started then completed (or failed), in order, with the decision", async () => {
    const dispatcher = new HookDispatcher();
    dispatcher.register(gate("one", says({ decision: HookDecisionKind.Allow })));
    dispatcher.register(gate("two", () => { throw new Error("x"); }, { failure: HookFailure.Open }));
    dispatcher.register(gate("three", says({ decision: HookDecisionKind.Ask })));
    const { records, record } = recorded();
    await dispatcher.gate(HookEvent.PreToolUse, toolPayload("bash"), { record });
    expect(records.map((one) => `${one.hookId}:${one.kind}`)).toEqual([
      "one:hook.started",
      "one:hook.completed",
      "two:hook.started",
      "two:hook.failed",
      "three:hook.started",
      "three:hook.completed",
    ]);
    const completed = records.filter((one) => one.kind === AiAgentEventKind.HookCompleted);
    expect(completed.map((one) => (one.kind === AiAgentEventKind.HookCompleted ? one.decision : null))).toEqual(["allow", "ask"]);
  });

  test("a recorder that throws does not reach the hook or the caller", async () => {
    const dispatcher = new HookDispatcher({ recorder: () => { throw new Error("sink down"); } });
    dispatcher.register(gate("g", says({ decision: HookDecisionKind.Allow })));
    expect((await dispatcher.gate(HookEvent.PreToolUse, toolPayload("bash"))).decision).toBe("allow");
  });

  test("a child dispatcher runs its hooks after the parent's", async () => {
    const parent = new HookDispatcher();
    const child = new HookDispatcher({ parent });
    const ran: string[] = [];
    child.register(gate("own", () => (ran.push("own"), undefined)));
    parent.register(gate("shared", () => (ran.push("shared"), undefined)));
    await child.gate(HookEvent.PreToolUse, toolPayload("bash"));
    expect(ran).toEqual(["shared", "own"]);
    expect(child.hooks().map((spec) => spec.id)).toEqual(["shared", "own"]);
  });
});
