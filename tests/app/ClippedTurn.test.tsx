import { afterEach, describe, expect, test } from "bun:test";

import { cleanup, fireEvent, render, releaseDom, waitFor } from "./Dom";

import type { AgentClient } from "@agent-harness/client-sdk";
import { ClientProvider } from "@agent-harness/app/client/ClientProvider";
import { QueryClientProvider, createQueryClient } from "@agent-harness/app/client/Query";
import { TurnCard } from "@agent-harness/app/features/chat/TurnCard";
import { resetDrawers } from "@agent-harness/app/features/chat/WorkDrawerState";
import { clippedNote, viewOfTranscript } from "@agent-harness/app/feed/TurnView";
import type { TranscriptTurn } from "@agent-harness/app/feed/TurnView";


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

describe("the whole turn is read when a work drawer opens", () => {
  const calls: string[] = [];
  let release: () => void = () => undefined;
  const client = {
    sessions: { turnChanges: { list: async () => ({ turns: [] }) } },
    turns: { get: async (input: { turnId: string }) => { calls.push(input.turnId); await new Promise<void>((resolve) => { release = resolve; }); return turn(false); } },
  } as unknown as AgentClient;
  const actions = { onCancel: () => undefined, onRetry: () => undefined, onRegenerate: () => undefined, onEdit: () => undefined, onBranch: () => undefined, onShowTimeline: () => undefined };
  const draw = (lean: boolean) =>
    render(
      <ClientProvider value={{ mode: "demo", client, label: "Fake" }}>
        <QueryClientProvider client={createQueryClient()}>
          <TurnCard view={viewOfTranscript(turn(lean))} sessionId="s1" isLast={false} busy={false} actions={actions} />
        </QueryClientProvider>
      </ClientProvider>,
    );

  test("not while the drawer is closed, once when it opens, and the whole output shows", async () => {
    calls.length = 0;
    const ui = draw(true);
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(calls).toEqual([]);
    fireEvent.click(ui.container.querySelector("[data-slot=work-drawer-trigger]")!);
    await waitFor(() => expect(calls).toEqual(["t1"]));
    fireEvent.click(ui.container.querySelector("[data-slot=work-drawer-content] button")!);
    expect(ui.container.textContent).toContain("Open the work steps to load it");
    expect(ui.container.textContent).not.toContain(TAIL);
    release();
    await waitFor(() => expect(ui.container.textContent).toContain(TAIL));
    expect(ui.container.textContent).not.toContain("Open the work steps to load it");
  });

  test("a turn read whole never reads again", async () => {
    calls.length = 0;
    const ui = draw(false);
    fireEvent.click(ui.container.querySelector("[data-slot=work-drawer-trigger]")!);
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(calls).toEqual([]);
  });
});
