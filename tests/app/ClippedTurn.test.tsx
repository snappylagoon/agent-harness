import { afterEach, describe, expect, test } from "bun:test";

import { cleanup, fireEvent, render, releaseDom, waitFor } from "./Dom";

import type { AgentClient } from "@agent-harness/client-sdk";
import { ClientProvider } from "@agent-harness/app/client/ClientProvider";
import { QueryClientProvider, createQueryClient } from "@agent-harness/app/client/Query";
import { TurnCard } from "@agent-harness/app/features/chat/TurnCard";
import { resetDrawers } from "@agent-harness/app/features/chat/WorkDrawerState";
import { withWholeResults } from "@agent-harness/app/features/chat/useFullTurn";
import { CompactionStatus } from "@agent-harness/app/feed/Reducer";
import { clippedNote, viewOfTranscript } from "@agent-harness/app/feed/TurnView";
import type { TranscriptTurn, TurnView } from "@agent-harness/app/feed/TurnView";
import { Placement, WorkPhase, clippedIdsOf, foldedGroups, workOf } from "@agent-harness/app/feed/TurnWork";


releaseDom();
afterEach(() => {
  cleanup();
  resetDrawers();
});

const HEAD = "[exit 0 in 0.1 s]\nstart of the output";
const TAIL = "THE-END-OF-A-LONG-OUTPUT";
const WHOLE = `${HEAD}\n${"x".repeat(5000)}\n${TAIL}`;

const turn = (lean: boolean): TranscriptTurn =>
  ({
    turn: { id: "t1", state: "final_answer", startedAt: "2026-01-01T00:00:00Z", endedAt: "2026-01-01T00:01:00Z", inputTokens: 0, outputTokens: 0, costUsd: null },
    messages: [
      { id: "m0", sequence: 0, createdAt: "2026-01-01T00:00:00Z", message: { role: "user", content: [{ kind: "text", text: "go" }] } },
      { id: "m1", sequence: 1, createdAt: "2026-01-01T00:00:10Z", message: { role: "assistant", content: [{ kind: "tool_use", toolUseId: "u1", name: "bash", input: { command: "ls" } }] } },
      { id: "m2", sequence: 2, createdAt: "2026-01-01T00:00:20Z", message: { role: "tool", content: [lean ? { kind: "tool_result", toolUseId: "u1", output: WHOLE.slice(0, 1024), outputBytes: WHOLE.length, isError: false } : { kind: "tool_result", toolUseId: "u1", output: WHOLE, isError: false }] } },
      { id: "m3", sequence: 3, createdAt: "2026-01-01T00:00:30Z", message: { role: "assistant", content: [{ kind: "text", text: "Done." }] } },
    ],
    toolCalls: [{ turnId: "t1", callId: "c1", toolUseId: "u1", state: "succeeded", call: { name: "bash", input: { command: "ls" }, state: "succeeded", result: lean ? null : { kind: "tool_result", toolUseId: "u1", output: WHOLE, isError: false }, error: null } }],
    separators: [],
  }) as unknown as TranscriptTurn;

describe("a lean turn view", () => {
  test("a clipped result is marked, noted and flags the turn", () => {
    const view = viewOfTranscript(turn(true));
    expect(view.clipped).toBe(true);
    expect(view.tools["c1"]!.outputBytes).toBe(WHOLE.length);
    expect(view.tools["c1"]!.output).toBe(WHOLE.slice(0, 1024) + clippedNote(WHOLE.length));
    expect(view.tools["c1"]!.output).not.toContain(TAIL);
  });

  test("a whole result is not flagged", () => {
    const view = viewOfTranscript(turn(false));
    expect(view.clipped).toBeUndefined();
    expect(view.tools["c1"]!.output).toBe(WHOLE);
  });
});

/** Two work drawers (a compaction line splits them), each with one clipped result: u1 in the first, u2 in the second. */
const twoGroups = (): TurnView => {
  const base = viewOfTranscript(turn(true));
  const first = base.tools["c1"]!;
  const second = { ...first, callId: "c2", toolUseId: "u2" };
  const parts: TurnView["parts"] = [
    { kind: "tool", callId: "c1" },
    { kind: "compaction", node: null, status: CompactionStatus.Done, separator: null },
    { kind: "tool", callId: "c2" },
    { kind: "text", text: "Done." },
  ];
  return { ...base, parts, tools: { c1: first, c2: second } };
};

describe("the folded groups of a turn", () => {
  test.each([
    ["one run of work", [Placement.Drawer, Placement.Drawer, Placement.Final], WorkPhase.Worked, [{ at: 0, length: 2 }]],
    ["a line outside splits the runs", [Placement.Drawer, Placement.Outside, Placement.Drawer, Placement.Final], WorkPhase.Worked, [{ at: 0, length: 1 }, { at: 2, length: 1 }]],
    ["while it works the answer being written is folded too", [Placement.Drawer, Placement.Outside, Placement.Drawer, Placement.Final], WorkPhase.Working, [{ at: 0, length: 1 }, { at: 2, length: 2 }]],
    ["no work", [Placement.Final], WorkPhase.Plain, []],
  ] as const)("%s", (_name, placements, phase, expected) => {
    expect(foldedGroups({ placements, final: null, steps: 0, phase })).toEqual(expected);
  });

  test("each group names only its own clipped tool use ids", () => {
    const view = twoGroups();
    const groups = foldedGroups(workOf(view));
    expect(groups.map((group) => clippedIdsOf(view, group))).toEqual([["u1"], ["u2"]]);
  });
});

describe("only the clipped results of the opened work drawer are read", () => {
  const calls: string[][] = [];
  let release: () => void = () => undefined;
  const client = {
    sessions: { turnChanges: { list: async () => ({ turns: [] }) } },
    turns: {
      toolResults: async (input: { toolUseIds: string[] }) => {
        calls.push(input.toolUseIds);
        await new Promise<void>((resolve) => { release = resolve; });
        return { items: input.toolUseIds.map((toolUseId) => ({ toolUseId, output: `${WHOLE}-${toolUseId}`, isError: false })) };
      },
    },
  } as unknown as AgentClient;
  const actions = { onCancel: () => undefined, onRetry: () => undefined, onRegenerate: () => undefined, onEdit: () => undefined, onBranch: () => undefined, onShowTimeline: () => undefined };
  const draw = (view: TurnView) =>
    render(
      <ClientProvider value={{ mode: "demo", client, label: "Fake" }}>
        <QueryClientProvider client={createQueryClient()}>
          <TurnCard view={view} sessionId="s1" isLast={false} busy={false} actions={actions} />
        </QueryClientProvider>
      </ClientProvider>,
    );

  test("nothing while closed; the newest group reads only its ids; the older group stays clipped", async () => {
    calls.length = 0;
    const ui = draw(twoGroups());
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(calls).toEqual([]);
    const triggers = ui.container.querySelectorAll("[data-slot=work-drawer-trigger]");
    expect(triggers.length).toBe(2);
    fireEvent.click(triggers[1]!);
    await waitFor(() => expect(calls).toEqual([["u2"]]));
    const contents = ui.container.querySelectorAll("[data-slot=work-drawer-content]");
    fireEvent.click(contents[contents.length - 1]!.querySelector("button")!);
    expect(ui.container.textContent).not.toContain(`${TAIL}-u2`);
    release();
    await waitFor(() => expect(ui.container.textContent).toContain(`${TAIL}-u2`));
    expect(calls).toEqual([["u2"]]);
  });

  test("a turn read whole never reads", async () => {
    calls.length = 0;
    const ui = draw(viewOfTranscript(turn(false)));
    fireEvent.click(ui.container.querySelector("[data-slot=work-drawer-trigger]")!);
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(calls).toEqual([]);
  });
});

describe("whole results laid over a clipped view", () => {
  test("a tool read whole loses its clip; the turn stays clipped while another tool is", () => {
    const view = twoGroups();
    const half = withWholeResults(view, [{ toolUseId: "u1", output: WHOLE, isError: true }]);
    expect(half.tools["c1"]).toMatchObject({ output: WHOLE, isError: true });
    expect(half.tools["c1"]!.outputBytes).toBeUndefined();
    expect(half.clipped).toBe(true);
    const all = withWholeResults(half, [{ toolUseId: "u2", output: WHOLE, isError: false }]);
    expect(all.clipped).toBe(false);
  });
});
