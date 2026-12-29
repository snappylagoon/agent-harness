import { describe, expect, test } from "bun:test";

import type { ToolView } from "@agent-harness/app/feed/Reducer";
import { PartStatus, reduceFeed, emptyLiveTurn } from "@agent-harness/app/feed/Reducer";
import { TurnStage } from "@agent-harness/app/feed/TurnStage";
import type { TurnView } from "@agent-harness/app/feed/TurnView";
import { viewOfLive } from "@agent-harness/app/feed/TurnView";
import { ACTIVITY_MAX, ACTIVITY_THINKING, Placement, WorkPhase, activityOf, activityText, elapsedOf, finalTextOf, formatElapsed, sectionSpanOf, workOf } from "@agent-harness/app/feed/TurnWork";


const tool = (callId: string, change: Partial<ToolView> = {}): ToolView => ({ callId, toolUseId: callId, name: "bash", input: {}, status: "succeeded", output: "ok", isError: false, askId: undefined, access: undefined, decidedBy: undefined, reason: undefined, ...change });
const handle = "Started job j1 for agent_builder. Its session is s2. It runs in the background.";

type Spec = { readonly parts: string; readonly tools?: Record<string, Partial<ToolView>>; readonly change?: Partial<TurnView> };

function build(spec: Spec): TurnView {
  const tools: Record<string, ToolView> = {};
  const parts = spec.parts.split(" ").filter((one) => one !== "").map((code): TurnView["parts"][number] => {
    if (code === "r") return { kind: "reasoning", text: "thinking" };
    if (code === "t") return { kind: "text", text: "said" };
    if (code === "u") return { kind: "user", status: PartStatus.Done, message: { messageId: null, text: "steer", attachments: [] } };
    if (code === "p") return { kind: "report", status: PartStatus.Done, results: [] };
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
    assignmentResults: [],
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
    ["a subagent creation in the middle stays out, order kept", { parts: "c1 c2 c3 t", tools: { c2: { name: "agent_builder", output: handle } } }, [D, O, D, F], WorkPhase.Worked],
    ["only a subagent creation: nothing to fold", { parts: "c1 t", tools: { c1: { output: handle } } }, [O, F], WorkPhase.Plain],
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

  test.each(["agent_builder", "agent_explorer", "agent_reviewer", "agent_message", "agent_ask_parent", "agent_stop"])(
    "%s stays outside across tool states without a job handle", (name) => {
      for (const status of ["pending", "running", "awaiting_approval", "succeeded", "failed", "denied"] as const) {
        const view = build({ parts: "c1 c2 c3 t", tools: { c2: { name, status, output: null } } });
        expect(workOf(view).placements).toEqual([D, O, D, F]);
      }
    },
  );

  test.each(["running", "succeeded", "failed", "awaiting_approval"] as const)("reading a delegate is work when %s", (status) => {
    const view = build({ parts: "r c1 r t", tools: { c1: { name: "agent_session", status } } });
    expect(workOf(view).placements).toEqual([D, status === "awaiting_approval" ? O : D, D, F]);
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

describe("the activity of a running turn", () => {
  const a = (change: Partial<Spec>): TurnView => build({ parts: "c1", tools: { c1: { name: "lookup", input: {}, status: "running" } }, ...change });
  const rows: readonly (readonly [string, Partial<Spec>, readonly string[], number])[] = [
    ["no tool at all: Thinking", { parts: "", tools: {} }, [ACTIVITY_THINKING], 0],
    ["a pending tool is not running", { tools: { c1: { name: "bash", input: { command: "ls" }, status: "pending" } } }, [ACTIVITY_THINKING], 0],
    ["a finished tool is not running", { tools: { c1: { name: "bash", input: { command: "ls" }, status: "succeeded" } } }, [ACTIVITY_THINKING], 0],
    ["a call waiting for an approval is not running", { tools: { c1: { name: "bash", input: { command: "ls" }, status: "awaiting_approval" } } }, [ACTIVITY_THINKING], 0],
    ["a tool not held by the view is ignored", { parts: "c1", tools: {} }, [ACTIVITY_THINKING], 0],
    ["a running unknown tool", {}, ["Running lookup"], 0],
    ["bash with a command", { tools: { c1: { name: "bash", input: { command: "rg -n foo src" }, status: "running" } } }, ["Running rg -n foo src"], 0],
    ["bash with no command", { tools: { c1: { name: "bash", input: {}, status: "running" } } }, ["Running bash"], 0],
    ["bash command cut by bashTitle", { tools: { c1: { name: "bash", input: { command: `echo ${"x".repeat(100)}` }, status: "running" } } }, [`Running echo ${"x".repeat(74)}\u2026`], 0],
    ["file_read read", { tools: { c1: { name: "file_read", input: { op: "read", path: "src/app.ts" }, status: "running" } } }, ["Reading app.ts"], 0],
    ["file_read list", { tools: { c1: { name: "file_read", input: { op: "list", path: "src/features/chat" }, status: "running" } } }, ["Listing chat"], 0],
    ["file_read with a Windows path", { tools: { c1: { name: "file_read", input: { op: "read", path: "C:\\work\\app.ts" }, status: "running" } } }, ["Reading app.ts"], 0],
    ["file_read with no path", { tools: { c1: { name: "file_read", input: { op: "read" }, status: "running" } } }, ["Reading a file"], 0],
    ["file_write edit", { tools: { c1: { name: "file_write", input: { op: "edit", path: "src/app.ts" }, status: "running" } } }, ["Editing app.ts"], 0],
    ["file_write write", { tools: { c1: { name: "file_write", input: { op: "write", path: "src/app.ts" }, status: "running" } } }, ["Writing app.ts"], 0],
    ["file_write with no path", { tools: { c1: { name: "file_write", input: { op: "edit" }, status: "running" } } }, ["Editing a file"], 0],
    ["move_file names the file moved", { tools: { c1: { name: "move_file", input: { from: "src/old.ts", to: "src/new.ts" }, status: "running" } } }, ["Moving old.ts"], 0],
    ["grep", { tools: { c1: { name: "grep", input: { pattern: "TODO" }, status: "running" } } }, ["Searching TODO"], 0],
    ["glob", { tools: { c1: { name: "glob", input: { pattern: "**/*.ts" }, status: "running" } } }, ["Finding **/*.ts"], 0],
    ["http_get names the host", { tools: { c1: { name: "http_get", input: { url: "https://example.com/a/b" }, status: "running" } } }, ["Fetching example.com"], 0],
    ["http_get without a url", { tools: { c1: { name: "http_get", input: {}, status: "running" } } }, ["Fetching a URL"], 0],
    ["current_time", { tools: { c1: { name: "current_time", input: {}, status: "running" } } }, ["Checking the time"], 0],
    ["a custom tool has no phrase of its own", { tools: { c1: { name: "mcp__notes__search", input: {}, status: "running" } } }, ["Running mcp__notes__search"], 0],
  ];
  test.each(rows)("%s", (_name, change, labels, more) => {
    const activity = activityOf(a(change));
    expect(activity.labels).toEqual(labels);
    expect(activity.more).toBe(more);
  });

  test("several running tools come in part order and are all named", () => {
    const view = build({
      parts: "c1 c2 c3",
      tools: {
        c1: { name: "bash", input: { command: "rg -n foo" }, status: "running" },
        c2: { name: "file_read", input: { op: "read", path: "src/app.ts" }, status: "running" },
        c3: { name: "lookup", input: {}, status: "succeeded" },
      },
    });
    expect(activityOf(view)).toEqual({ labels: ["Running rg -n foo", "Reading app.ts"], more: 0 });
    expect(activityText(activityOf(view))).toBe("Running rg -n foo, Reading app.ts");
  });

  test("a tool part whose call is not the view's is skipped, and the same call twice is named once", () => {
    const view = build({ parts: "c1 c1 c2", tools: { c1: { name: "bash", input: { command: "ls" }, status: "running" }, c2: { name: "lookup", input: {}, status: "running" } } });
    expect(activityOf(view).labels).toEqual(["Running ls", "Running lookup"]);
  });

  test(`past ${ACTIVITY_MAX} running tools the rest are counted and named "+N more"`, () => {
    const ids = ["c1", "c2", "c3", "c4", "c5"] as const;
    const view = build({ parts: ids.join(" "), tools: Object.fromEntries(ids.map((id) => [id, { name: "lookup", input: {}, status: "running" }])) });
    expect(activityOf(view)).toEqual({ labels: ["Running lookup", "Running lookup", "Running lookup"], more: 2 });
    expect(activityText(activityOf(view))).toBe("Running lookup, Running lookup, Running lookup +2 more");
  });

  test("no running tool reads Thinking", () => {
    expect(activityText(activityOf(build({ parts: "", tools: {} })))).toBe("Thinking");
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
    live = reduceFeed(live, { e: { kind: "feed.end", seq: 2, at: "2026-01-01T00:01:16.000Z", turnId: "t1", state: "final_answer" } });
    const view = viewOfLive(live, "t1");
    expect(view.startedAt).toBe(Date.parse("2026-01-01T00:00:00.000Z"));
    expect(formatElapsed(elapsedOf(view, 0))).toBe("1m 16s");
  });
});

describe("sectionSpanOf, the length of one work section", () => {
  const base = { live: true, startedAt: 1000, endedAt: null } as never;
  const view = (partTimes: readonly (number | null)[] | undefined, extra: object = {}): never => ({ ...(base as object), partTimes, ...extra }) as never;
  test.each([
    { name: "without part times it borrows the whole turn", times: undefined, at: 2, length: 1, first: false, last: false, want: { live: true, startedAt: 1000, endedAt: null } },
    { name: "the first section starts with the turn and ends where the next outside part began", times: [1200, 5000, 6000], at: 0, length: 1, first: true, last: false, want: { live: false, startedAt: 1000, endedAt: 5000 } },
    { name: "a middle section starts at its first step", times: [1200, 5000, 6000, 9000], at: 2, length: 1, first: false, last: false, want: { live: false, startedAt: 6000, endedAt: 9000 } },
    { name: "the last section of a live turn keeps running", times: [1200, 5000, 6000], at: 2, length: 1, first: false, last: true, want: { live: true, startedAt: 6000, endedAt: null } },
    { name: "an unknown time falls back to the whole turn", times: [1200, null, null], at: 2, length: 1, first: false, last: true, want: { live: true, startedAt: 1000, endedAt: null } },
  ])("$name", ({ times, at, length, first, last, want }) => {
    expect(sectionSpanOf(view(times), at, length, first, last)).toMatchObject(want);
  });
  test("the last section of a finished turn ends with the turn", () => {
    expect(sectionSpanOf(view([1200, 5000], { live: false, endedAt: 9000 }), 1, 1, false, true)).toEqual({ live: false, startedAt: 5000, endedAt: 9000 });
  });
});

test("a live part keeps the time of the event that added it", () => {
  const line = (e: Record<string, unknown>) => ({ e });
  let live = emptyLiveTurn("go", "t1");
  live = reduceFeed(live, line({ seq: 1, at: "2026-01-01T00:00:01.000Z", kind: "operation.started", operation: "compaction.context", node: "n" }));
  expect(live.partTimes).toEqual([Date.parse("2026-01-01T00:00:01.000Z")]);
});
