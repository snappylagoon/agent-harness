import { describe, expect, test } from "bun:test";

import { AiAgentEventKind } from "@agent-harness/agent/events/Kinds";
import { AiCallerSchema } from "@agent-harness/core/Caller";
import { SessionTurnState } from "@agent-harness/sessions/records/index";

import type { JournalLine } from "../support/JournalVerifier";
import { answerOf, approveExcept, callsOfTool, frontMatterOf, mcpRegistryName, newNonce, planAnswers, pollUntil, runTurn, skillFileProblems, skillLoadedBefore, staleMessage, toolCallsOf } from "./FullFlowSteps";
import type { AskRecord, TurnHost } from "./FullFlowSteps";

const K = AiAgentEventKind;
const caller = AiCallerSchema.parse({ id: "ann" });

const started = (seq: number, id: string, name: string, input: Record<string, unknown> = {}): JournalLine => ({ c: "commit", e: { kind: K.ToolStarted, seq, call: { toolUseId: id, name, input } } });
const result = (seq: number, id: string, name: string, state = "succeeded"): JournalLine => ({ c: "commit", e: { kind: K.ToolResult, seq, call: { toolUseId: id, name, state } } });

describe("nonces", () => {
  test("are shaped, and two differ", () => {
    const [a, b] = [newNonce(), newNonce()];
    expect(a).toMatch(/^golden[a-z0-9]{8}$/);
    expect(a).not.toBe(b);
  });

  test("follow the random source", () => {
    expect(newNonce(() => new Uint8Array(8))).toBe("goldenaaaaaaaa");
  });
});

describe("pollUntil", () => {
  test("returns the first value that is not empty", async () => {
    let calls = 0;
    const found = await pollUntil("step", async () => ((calls += 1) === 3 ? "x" : null), { timeoutMs: 1_000, intervalMs: 1 });
    expect([found, calls]).toEqual(["x", 3]);
  });

  test("says STALE and rejects past the timeout, without a real wait", async () => {
    let now = 0;
    const waits: number[] = [];
    const sleep = async (ms: number): Promise<void> => void (now += ms, waits.push(ms));
    await expect(pollUntil("the step", async () => false, { timeoutMs: 100, intervalMs: 40, now: () => now, sleep })).rejects.toThrow(staleMessage("the step", "no result in 100 ms"));
    expect(waits).toEqual([40, 40, 40]);
  });
});

describe("approvals", () => {
  const waiting = [
    { sessionId: "s", turnId: "t1", askId: "a1", tool: "mcp_install", input: {} },
    { sessionId: "s", turnId: "t1", askId: "a2", tool: "golden_wipe", input: {} },
    { sessionId: "s", turnId: "t2", askId: "a3", tool: "skill_create", input: {} },
  ];

  test.each([
    ["every ask of the turn, approved unless denied", new Set<string>(), ["a1:true", "a2:false"]],
    ["an ask already answered is left out", new Set(["a1"]), ["a2:false"]],
  ])("planAnswers: %s", (_name, answered, expected) => {
    const plan = planAnswers(waiting, answered, "t1", approveExcept("golden_wipe"));
    expect(plan.map((one) => `${one.ask.askId}:${one.approved}`)).toEqual(expected);
  });
});

/** A host whose turn waits on `asks`, then ends in `state` once every ask is answered (or never, with `never`). */
function fakeHost(asks: readonly string[], state: string, never = false): { host: TurnHost; answers: string[] } {
  const answers: string[] = [];
  const host = {
    startTurn: async () => ({ turn: { id: "t1" } }),
    listWaiting: async () => ({ items: asks.map((tool, at) => ({ sessionId: "s", turnId: "t1", askId: `a${at}`, tool, input: {} })).filter((ask) => !answers.some((one) => one.startsWith(`${ask.askId}:`))) }),
    answerTurn: async (input: { askId: string; approved: boolean }) => void answers.push(`${input.askId}:${input.approved}`),
    getTurn: async () => ({ turn: { state: never || answers.length < asks.length ? SessionTurnState.AwaitingApproval : state }, messages: [] }),
  } as unknown as TurnHost;
  return { host, answers };
}

describe("runTurn", () => {
  test("answers each ask once by the policy, records it, and returns the end state", async () => {
    const { host, answers } = fakeHost(["mcp_install", "golden_wipe"], SessionTurnState.FinalAnswer);
    const record: AskRecord[] = [];
    const run = await runTurn({ host, caller, sessionId: "s", message: "hi", step: "t", approves: approveExcept("golden_wipe"), record, timeoutMs: 1_000, intervalMs: 1 });
    expect(answers).toEqual(["a0:true", "a1:false"]);
    expect(record.map((one) => [one.tool, one.approved])).toEqual([["mcp_install", true], ["golden_wipe", false]]);
    expect(run.state).toBe(SessionTurnState.FinalAnswer);
  });

  test("a turn that never ends is STALE, not a hang", async () => {
    const { host } = fakeHost([], SessionTurnState.FinalAnswer, true);
    await expect(runTurn({ host, caller, sessionId: "s", message: "hi", step: "stuck turn", approves: () => true, record: [], timeoutMs: 30, intervalMs: 5 })).rejects.toThrow("STALE: stuck turn");
  });

  test("a message that was queued, not started, is refused", async () => {
    const host = { startTurn: async () => ({ turn: null }) } as unknown as TurnHost;
    await expect(runTurn({ host, caller, sessionId: "s", message: "hi", step: "q", approves: () => true, record: [] })).rejects.toThrow("queued");
  });

  test("answerOf joins the assistant text only", () => {
    const text = (role: string, value: string) => ({ message: { role: { value: role }, content: [{ kind: "text", text: value }] } }) as never;
    expect(answerOf([text("user", "question"), text("assistant", "one"), text("assistant", "two")])).toBe("one\ntwo");
  });
});

describe("tool calls of a journal", () => {
  const lines = [
    started(10, "u1", "skills", { skill_name: "agha-add-mcp" }),
    result(11, "u1", "skills"),
    started(12, "u2", "mcp_install"),
    started(13, "u3", mcpRegistryName("fx", "echo")),
    result(15, "u3", mcpRegistryName("fx", "echo")),
    result(16, "u2", "mcp_install", "denied"),
  ];

  test("pairs a start with its result by call id", () => {
    const calls = toolCallsOf(lines);
    expect(calls.map((call) => [call.name, call.startedSeq, call.resultSeq, call.state])).toEqual([
      ["skills", 10, 11, "succeeded"],
      ["mcp_install", 12, 16, "denied"],
      ["fx___echo", 13, 15, "succeeded"],
    ]);
  });

  test("a start without a result has no result seq", () => {
    expect(toolCallsOf([started(1, "u", "a")])[0]).toMatchObject({ startedSeq: 1, resultSeq: null, state: null });
  });

  test("callsOfTool filters by name", () => {
    expect(callsOfTool(toolCallsOf(lines), "fx___delete_all")).toEqual([]);
  });

  test.each([
    ["the skill loads first", "agha-add-mcp", "mcp_install", true],
    ["another skill was loaded", "agha-add-skill", "mcp_install", false],
    ["the tool never ran", "agha-add-mcp", "skill_create", false],
  ])("skillLoadedBefore: %s", (_name, skill, tool, expected) => {
    expect(skillLoadedBefore(toolCallsOf(lines), "skills", skill, tool)).toBe(expected);
  });

  test("skillLoadedBefore is false when the skill loads after the tool", () => {
    const late = [started(1, "u2", "skill_create"), started(2, "u1", "skills", { skill_name: "agha-add-skill" })];
    expect(skillLoadedBefore(toolCallsOf(late), "skills", "agha-add-skill", "skill_create")).toBe(false);
  });
});

describe("SKILL.md", () => {
  const good = "---\nname: fx-sum\ndescription: \"Adds two numbers.\"\nloading: on_demand\n---\nCall fx___add.\n";

  test("front matter is read as written", () => {
    expect(frontMatterOf(good)).toMatchObject({ name: "fx-sum", loading: "on_demand" });
  });

  test.each([
    ["a good file", good, []],
    ["a Windows file", good.replaceAll("\n", "\r\n"), []],
    ["no front matter", "just text", ["no front matter"]],
    ["an unclosed block", "---\nname: fx-sum\n", ["no front matter"]],
    ["another name", good.replace("name: fx-sum", "name: other"), ['name is "other", not "fx-sum"']],
    ["an empty description", good.replace("\"Adds two numbers.\"", "\"\""), ["description is empty"]],
    ["no body", "---\nname: fx-sum\ndescription: x\n---\n", ["body is empty"]],
  ])("skillFileProblems: %s", (_name, text, expected) => {
    expect(skillFileProblems(text, "fx-sum")).toEqual(expected);
  });
});
