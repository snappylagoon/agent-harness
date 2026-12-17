import { describe, expect, test } from "bun:test";

import type { ToolView } from "@agent-harness/app/feed/Reducer";
import { reduceFeed, emptyLiveTurn } from "@agent-harness/app/feed/Reducer";
import { TurnStage } from "@agent-harness/app/feed/TurnStage";
import type { TurnView } from "@agent-harness/app/feed/TurnView";
import { viewOfLive } from "@agent-harness/app/feed/TurnView";
import { Placement, WorkPhase, elapsedOf, finalTextOf, formatElapsed, workOf } from "@agent-harness/app/feed/TurnWork";

// What folds into the "Worked for" drawer and what stays out (feed/TurnWork.ts): one row per kind of turn, then the clock.

const tool = (callId: string, change: Partial<ToolView> = {}): ToolView => ({ callId, toolUseId: callId, name: "bash", input: {}, status: "succeeded", output: "ok", isError: false, askId: null, access: null, decidedBy: null, reason: null, ...change });
const handle = "Started job j1 for agent_builder. Its session is s2. It runs in the background.";

type Spec = { readonly parts: string; readonly tools?: Record<string, Partial<ToolView>>; readonly change?: Partial<TurnView> };

// The parts as a word each: r reasoning, t text, u a steer message, p a report, anything else (c1, c2) a tool call of that id.
function build(spec: Spec): TurnView {
  const tools: Record<string, ToolView> = {};
  const parts = spec.parts.split(" ").filter((one) => one !== "").map((code): TurnView["parts"][number] => {
    if (code === "r") return { kind: "reasoning", text: "thinking" };
    if (code === "t") return { kind: "text", text: "said" };
    if (code === "u") return { kind: "user", message: { messageId: null, text: "steer", attachments: [] } };
    if (code === "p") return { kind: "report", results: [] };
    tools[code] = tool(code, spec.tools?.[code] ?? {});
    return { kind: "tool", callId: code };
  });
  return {
    turnId: "t1",
    state: TurnStage.FinalAnswer,
    live: false,
    userText: "hi",
    userMessages: [],
    attachments: [],
    trigger: null,
    jobId: null,
    delegateResults: [],
    parts,
    tools,
    streaming: "",
    reasoning: "",
    error: null,
    retrying: null,
    usage: null,
    model: null,
    answerMessageId: null,
    userMessageId: null,
    separators: [],
    skillLoads: [],
    skillChecks: [],
    ...spec.change,
  };
}

const D = Placement.Drawer;
const O = Placement.Outside;
const F = Placement.Final;

describe("what folds into the drawer", () => {
  const rows: readonly (readonly [string, Spec, readonly Placement[], WorkPhase])[] = [
    ["no tools, just an answer: no drawer", { parts: "t" }, [F], WorkPhase.Plain],
    ["a thought and an answer", { parts: "r t" }, [D, F], WorkPhase.Worked],
    ["tools, text between them, then the answer", { parts: "c1 t c2 t" }, [D, D, D, F], WorkPhase.Worked],
    ["a sub-agent creation in the middle stays out, order kept", { parts: "c1 c2 c3 t", tools: { c2: { name: "agent_builder", output: handle } } }, [D, O, D, F], WorkPhase.Worked],
    ["only a sub-agent creation: nothing to fold", { parts: "c1 t", tools: { c1: { output: handle } } }, [O, F], WorkPhase.Plain],
    ["a call waiting for an approval stays visible", { parts: "c1 c2", tools: { c2: { status: "awaiting_approval" } }, change: { state: TurnStage.Canceled } }, [D, O], WorkPhase.Worked],
    ["a steer message and a report stay where they came", { parts: "c1 u c2 p t" }, [D, O, D, O, F], WorkPhase.Worked],
    ["a turn that ended on a step has no final message", { parts: "t c1" }, [D, D], WorkPhase.Worked],
    ["a failed turn keeps its last text outside", { parts: "c1 t", change: { state: TurnStage.Failed, error: "boom" } }, [D, F], WorkPhase.Worked],
    ["a failed turn before any step: the error only", { parts: "", change: { state: TurnStage.Failed, error: "boom" } }, [], WorkPhase.Plain],
    ["a canceled turn with one tool", { parts: "c1", change: { state: TurnStage.Canceled } }, [D], WorkPhase.Worked],
    ["an empty answer after tools: no final", { parts: "c1 c2" }, [D, D], WorkPhase.Worked],
    ["many tools", { parts: "c1 c2 c3 c4 c5 c6 c7 c8 t" }, [D, D, D, D, D, D, D, D, F], WorkPhase.Worked],
  ];
  test.each(rows)("%s", (_name, spec, placements, phase) => {
    const work = workOf(build(spec));
    expect(work.placements).toEqual(placements);
    expect(work.phase).toBe(phase);
  });

  test("a call the view does not hold draws nothing, so it stays out", () => {
    const view = build({ parts: "c1 t" });
    delete (view.tools as Record<string, ToolView>)["c1"];
    expect(workOf(view).placements).toEqual([O, F]);
  });

  test("a thought still open at the end of a stored turn is a step", () => {
    const work = workOf(build({ parts: "t", change: { reasoning: "half a thought", state: TurnStage.Canceled } }));
    expect(work.steps).toBe(1);
    expect(work.phase).toBe(WorkPhase.Worked);
  });

  test("the final message is the last text; copy reads it alone", () => {
    const view = build({ parts: "c1 t t" });
    expect(workOf(view).final).toBe(2);
    expect(finalTextOf(view, workOf(view))).toBe("said");
  });
});

describe("the phase of a live turn", () => {
  const rows: readonly (readonly [string, Partial<TurnView>, WorkPhase])[] = [
    ["running", { live: true, state: TurnStage.Running }, WorkPhase.Working],
    ["streaming text", { live: true, state: TurnStage.Running, streaming: "Hel" }, WorkPhase.Working],
    ["waiting for an approval", { live: true, state: TurnStage.AwaitingApproval }, WorkPhase.Working],
    ["queued", { live: true, state: TurnStage.Pending }, WorkPhase.Queued],
  ];
  test.each(rows)("%s", (_name, change, phase) => {
    expect(workOf(build({ parts: "c1 t", change })).phase).toBe(phase);
  });
});

describe("how long the turn worked", () => {
  const rows: readonly (readonly [number | null | undefined, string | null])[] = [
    [0, "0s"],
    [7000, "7s"],
    [59000, "59s"],
    [60000, "1m"],
    [61000, "1m 1s"],
    [76000, "1m 16s"],
    [3599000, "59m 59s"],
    [3600000, "1h"],
    [3720000, "1h 2m"],
    [999, "0s"],
    [-1, null],
    [null, null],
    [undefined, null],
    [Number.NaN, null],
  ];
  test.each(rows)("%p is %p", (ms, label) => {
    expect(formatElapsed(ms)).toBe(label);
  });

  test("an ended turn is measured by its own two times, not by the clock", () => {
    const view = { live: false, startedAt: 1000, endedAt: 77000 };
    expect(elapsedOf(view, 0)).toBe(76000);
    expect(elapsedOf(view, 9_000_000)).toBe(76000);
  });

  test("a live turn is measured up to now; a turn with no start has no length", () => {
    expect(elapsedOf({ live: true, startedAt: 1000, endedAt: null }, 13000)).toBe(12000);
    expect(elapsedOf({ live: true, startedAt: null, endedAt: null }, 13000)).toBeNull();
    expect(elapsedOf({ live: false, startedAt: 1000, endedAt: null }, 13000)).toBeNull();
  });

  test("the feed's `at` starts and ends the clock of a live turn", () => {
    let live = emptyLiveTurn("hi", "t1");
    live = reduceFeed(live, { e: { kind: "turn.started", seq: 1, at: "2026-01-01T00:00:00.000Z", turnId: "t1" } });
    live = reduceFeed(live, { e: { kind: "turn.ended", seq: 2, at: "2026-01-01T00:01:16.000Z", turnId: "t1", state: "final_answer" } });
    const view = viewOfLive(live, "t1");
    expect(view.startedAt).toBe(Date.parse("2026-01-01T00:00:00.000Z"));
    expect(formatElapsed(elapsedOf(view, 0))).toBe("1m 16s");
  });
});
