import { afterEach, beforeEach, describe, expect, test } from "bun:test";

import { ClientProvider } from "@agent-harness/app/client/ClientProvider";
import { QueryClientProvider, createQueryClient } from "@agent-harness/app/client/Query";
import { createDemoBackend } from "@agent-harness/app/demo/Backend";
import { TurnMessages } from "@agent-harness/app/features/chat/TurnMessages";
import { FeedKind } from "@agent-harness/app/feed/Kinds";
import { emptyLiveTurn, reduceFeed } from "@agent-harness/app/feed/Reducer";
import type { LiveTurn } from "@agent-harness/app/feed/Reducer";
import { viewOfLive, viewOfTranscript } from "@agent-harness/app/feed/TurnView";
import type { TranscriptTurn } from "@agent-harness/app/feed/TurnView";

import { cleanup, fireEvent, render } from "./Dom";

import { resetDrawers } from "@agent-harness/app/features/chat/WorkDrawerState";
import { CLOSE } from "@agent-harness/agent/default/nodes/Close";
import { drive } from "@agent-harness/agent/harness/Drive";
import { aiHarnessEnd, aiModelDelta, aiModelStarted, aiModelFinished, aiToolStarted, aiToolEnded } from "@agent-harness/agent/harness/Signals";
import type { AiHarnessSignal } from "@agent-harness/agent/harness/Signals";
import { Normaliser } from "@agent-harness/agent/harness/cli/Normaliser";
import { aiSteer } from "@agent-harness/agent/engine/Steering";
import { AiAgentCommandName, AiAgentEventKind } from "@agent-harness/agent/events/Kinds";
import { AiTurnOutcome } from "@agent-harness/agent/records/Outcome";
import { CodexReader } from "@agent-harness/harnesses/codex/Reader";
import { CodexNotification, CodexItemType } from "@agent-harness/harnesses/codex/Protocol";
import { agentContext, recordingStep, user, answer, toolCall } from "../agent/EngineSupport";
import { AiTurnSchema } from "@agent-harness/core/generation/index";
import { aiToolCompleted } from "@agent-harness/agent/tools/Contract";

beforeEach(resetDrawers);
afterEach(cleanup);

const text = (role: string, said: string) => ({ role, content: [{ kind: "text", text: said }] });
const thinking = (thought: string, rest: unknown[]) => ({ role: "assistant", content: [{ kind: "reasoning", text: thought }, ...rest] });
const turn = (messages: readonly unknown[]): TranscriptTurn =>
  ({
    turn: { id: "t1", state: "running", inputTokens: 0, outputTokens: 0, costUsd: null },
    messages: messages.map((message, at) => ({ id: `m${at}`, sequence: at, message })),
    toolCalls: [],
    separators: [],
  }) as unknown as TranscriptTurn;
const toolUse = { role: "assistant", content: [{ kind: "tool_use", toolUseId: "u1", name: "bash", input: { command: "bun test" } }] };
const toolResult = { role: "tool", content: [{ kind: "tool_result", toolUseId: "u1", output: "ok" }] };
const report = '<delegate_result job="j1" session="s1" status="done">\nAll green.\n</delegate_result>';

const MESSAGES = [
  text("user", "brief"),
  thinking("plan the run", [{ kind: "text", text: "Starting." }]),
  toolUse,
  toolResult,
  text("user", "How is the progress?"),
  thinking("answer briefly", [{ kind: "text", text: "Tests are running." }]),
  text("user", report),
];

describe("the order of a turn", () => {
  test.each(["text", "commentary", "reasoning", "tool", "tool_stream"] as const)("an accepted steer cuts %s progress using only shared harness signals", async (kind) => {
    const { step, events } = recordingStep();
    const liveNow = () => viewOfLive(events.reduce<LiveTurn>((state, event, index) => reduceFeed(state, { e: { ...JSON.parse(JSON.stringify(event)), seq: index + 1 } }), { ...emptyLiveTurn("brief", "t1"), userSeen: true }), "t1");
    const show = (view: ReturnType<typeof viewOfLive>) => {
      const demo = createDemoBackend({ validate: true });
      return render(<ClientProvider value={{ client: demo.client, mode: "demo", label: "demo" }}><QueryClientProvider client={createQueryClient()}><TurnMessages view={view} sessionId="s0" /></QueryClientProvider></ClientProvider>);
    };
    async function* signals(): AsyncGenerator<AiHarnessSignal, void, undefined> {
      yield aiModelStarted("m1", "fixture:model");
      if (kind === "tool") {
        yield aiModelFinished(toolCall("bash", { id: "old-use", input: { command: "echo before" } }));
        yield aiToolStarted("old-use");
      } else if (kind === "tool_stream") {
        yield aiModelDelta("m1", { kind: "tool_use_start", index: 0, toolUseId: "old-use", name: "bash" });
      } else {
        yield aiModelDelta("m1", kind === "reasoning"
          ? { kind: "reasoning", index: 0, text: "Before.", signature: null, redactedData: null }
          : { kind: "text", index: 0, text: "Before.", ...(kind === "commentary" ? { phase: "commentary" as const } : {}) });
      }
      const steer = aiSteer(AiAgentCommandName.Inject, user("steer", "Change direction."));
      step.steering.submit(steer);
      step.steering.acknowledge(steer);
      yield { signal: "runtime", sessionId: null, update: { kind: "usage", used: 12, window: 100 } };
      const interim = show(liveNow());
      const drawers = [...interim.container.querySelectorAll<HTMLButtonElement>("[data-slot=work-drawer-trigger]")];
      expect(drawers).toHaveLength(2);
      expect(drawers[1]!.textContent).not.toContain("Final answer");
      expect(drawers[1]!.textContent).not.toContain("echo before");
      for (const drawer of drawers) fireEvent.click(drawer);
      const regions = interim.getAllByRole("region", { name: "Work steps" });
      expect(regions[0]!.querySelector("[data-slot=turn-spinner]")).toBeNull();
      expect(regions[1]!.querySelector("[data-slot=turn-spinner]")).not.toBeNull();
      interim.unmount();
      resetDrawers();
      if (kind === "tool" || kind === "tool_stream") {
        if (kind === "tool_stream") {
          yield aiModelFinished(toolCall("bash", { id: "old-use", input: { command: "echo before" } }));
          yield aiToolStarted("old-use");
        }
        yield aiToolEnded("old-use", aiToolCompleted("finished late"));
        yield aiModelStarted("m2", "fixture:model");
        yield aiModelFinished(answer("After."));
      } else {
        yield aiModelDelta("m1", { kind: "text", index: kind === "reasoning" ? 1 : 0, text: "After." });
        const generation = answer("Before.After.");
        yield aiModelFinished(kind === "reasoning" ? AiTurnSchema.parse({ ...generation, message: { ...generation.message, content: [{ kind: "reasoning", text: "Before." }, { kind: "text", text: "After." }] } }) : generation);
      }
      yield aiModelStarted("m3", "fixture:model");
      yield aiModelFinished(toolCall("bash", { id: "new-use", input: { command: "echo after" } }));
      yield aiToolStarted("new-use");
      yield aiToolEnded("new-use", aiToolCompleted("done"));
      yield aiHarnessEnd(AiTurnOutcome.Completed);
    }
    const result = await drive(signals(), agentContext([user("initial", "brief")]), step, { name: "fixture", closer: CLOSE });
    const saved = turn(JSON.parse(JSON.stringify(result.context.turn.messages)));
    const calls = events.filter((event) => event.kind === AiAgentEventKind.ToolResult).map((event) => ({ callId: event.call.callId, toolUseId: event.call.toolUseId, state: event.call.state, call: JSON.parse(JSON.stringify(event.call)) }));
    for (const view of [liveNow(), viewOfTranscript({ ...saved, toolCalls: calls } as TranscriptTurn)]) {
      expect(view.parts.map((part) => part.kind)).toEqual([(kind === "tool" || kind === "tool_stream") ? "tool" : kind === "reasoning" ? "reasoning" : "text", "user", "text", "tool"]);
      expect(view.userMessages.filter((message) => message.text === "Change direction.")).toHaveLength(1);
      if (kind === "tool" || kind === "tool_stream") {
        const old = Object.values(view.tools).find((tool) => tool.toolUseId === "old-use");
        expect(old).toMatchObject({ status: "succeeded", output: "finished late" });
      }
    }
  });

  test("a Codex steer accepted after initial commentary splits live and saved work", async () => {
    const { step, events } = recordingStep();
    const reader = new CodexReader();
    const normaliser = new Normaliser({ address: "fixture:model" });
    const notify = (method: string, params: Record<string, unknown>) => normaliser.feed(reader.read(method, params) ?? []);
    async function* signals(): AsyncGenerator<AiHarnessSignal, void, undefined> {
      yield* notify(CodexNotification.ItemStarted, { item: { id: "a1", type: CodexItemType.AgentMessage, phase: "commentary" } });
      yield* notify(CodexNotification.AgentMessageDelta, { itemId: "a1", delta: "Starting." });
      yield* notify(CodexNotification.ItemCompleted, { item: { id: "a1", type: CodexItemType.AgentMessage, text: "Starting." } });
      const steer = aiSteer(AiAgentCommandName.Inject, user("steer", "How is the progress?"));
      step.steering.submit(steer);
      step.steering.acknowledge(steer);
      yield* notify(CodexNotification.ItemStarted, { item: { id: "a2", type: CodexItemType.AgentMessage, phase: "commentary" } });
      yield* notify(CodexNotification.AgentMessageDelta, { itemId: "a2", delta: "Tests are running." });
      yield* notify(CodexNotification.ItemCompleted, { item: { id: "a2", type: CodexItemType.AgentMessage, text: "Tests are running." } });
      yield* notify(CodexNotification.ItemStarted, { item: { id: "c1", type: CodexItemType.CommandExecution, command: "ls" } });
      yield* notify(CodexNotification.ItemCompleted, { item: { id: "c1", type: CodexItemType.CommandExecution, command: "ls", status: "completed", aggregatedOutput: "ok", exitCode: 0 } });
      yield aiHarnessEnd(AiTurnOutcome.Completed);
    }
    const result = await drive(signals(), agentContext([user("initial", "brief")]), step, { name: "codex", closer: CLOSE });
    const saved = viewOfTranscript(turn(JSON.parse(JSON.stringify(result.context.turn.messages))));
    // The real turn opener emits the request before the driver starts.
    const live = viewOfLive(events.reduce<LiveTurn>((state, event, index) => reduceFeed(state, { e: { ...JSON.parse(JSON.stringify(event)), seq: index + 1 } }), { ...emptyLiveTurn("brief", "t1"), userSeen: true }), "t1");
    expect(result.status).toBe(AiTurnOutcome.Completed);
    for (const view of [saved, live]) {
      expect(view.parts.map((part) => part.kind)).toEqual(["text", "user", "text", "tool"]);
      const demo = createDemoBackend({ validate: true });
      const ui = render(<ClientProvider value={{ client: demo.client, mode: "demo", label: "demo" }}><QueryClientProvider client={createQueryClient()}><TurnMessages view={view} sessionId="s0" /></QueryClientProvider></ClientProvider>);
      const triggers = [...ui.container.querySelectorAll<HTMLButtonElement>("[data-slot=work-drawer-trigger]")];
      expect(triggers).toHaveLength(2);
      for (const trigger of triggers) fireEvent.click(trigger);
      const content = ui.container.textContent ?? "";
      const positions = ["Starting.", "How is the progress?", "Tests are running."].map((word) => content.indexOf(word));
      expect(positions.every((at) => at >= 0)).toBe(true);
      expect(positions).toEqual([...positions].sort((a, b) => a - b));
      ui.unmount();
      resetDrawers();
    }
  });

  test("stored parts follow the order of the messages", () => {
    const view = viewOfTranscript(turn(MESSAGES));
    expect(view.parts.map((part) => part.kind)).toEqual(["reasoning", "text", "tool", "user", "reasoning", "text", "report"]);
    expect(view.userMessages[0]!.text).toBe("brief");
  });

  test("live parts are the same as the stored ones", () => {
    const events = MESSAGES.map((message, at) => ({ e: { kind: FeedKind.messageAppended, seq: at + 1, message } }));
    const live = viewOfLive(events.reduce(reduceFeed, emptyLiveTurn("brief", "t1")), "t1");
    expect(live.parts.map((part) => part.kind)).toEqual(["reasoning", "text", "tool", "user", "reasoning", "text", "report"]);
  });

  test("is drawn in that order", () => {
    const demo = createDemoBackend({ validate: true });
    const ui = render(
      <ClientProvider value={{ client: demo.client, mode: "demo", label: "demo" }}>
        <QueryClientProvider client={createQueryClient()}>
          <TurnMessages view={viewOfTranscript(turn(MESSAGES))} sessionId="s0" />
        </QueryClientProvider>
      </ClientProvider>,
    );
    const triggers = [...ui.container.querySelectorAll<HTMLButtonElement>("[data-slot=work-drawer-trigger]")];
    expect(triggers).toHaveLength(2);
    // Each "Worked for" section keeps its own state: open both to read the turn in full.
    for (const trigger of triggers) fireEvent.click(trigger);
    expect(triggers.every((trigger) => trigger.getAttribute("aria-expanded") === "true")).toBe(true);

    const content = ui.container.textContent ?? "";
    const words = ["brief", "Starting.", "bun test", "How is the progress?", "Tests are running."];
    const at = words.map((word) => content.indexOf(word));
    expect(at.every((index) => index >= 0)).toBe(true);
    expect([...at].sort((a, b) => a - b)).toEqual(at);

    const steer = [...ui.container.querySelectorAll("*")].filter((one) => one.childElementCount === 0 && one.textContent === "How is the progress?")[0]!;
    expect(steer.closest("[data-slot=work-drawer-content]")).toBeNull();
    const panels = [...ui.container.querySelectorAll("[data-slot=work-drawer-content]")];
    expect(panels).toHaveLength(2);
    expect(panels[0]!.contains(steer)).toBe(false);
    expect(panels[1]!.contains(steer)).toBe(false);
    expect(panels[0]!.compareDocumentPosition(steer) & Node.DOCUMENT_POSITION_FOLLOWING).not.toBe(0);
    expect(panels[1]!.compareDocumentPosition(steer) & Node.DOCUMENT_POSITION_PRECEDING).not.toBe(0);

    expect(ui.container.textContent?.match(/Thought/g)).toHaveLength(2);
  });

const toolJobReport = '<delegate_result job="j2" call="u2" status="done">\nbash succeeded\n[exit 0 in 1.2 s]\ndone\n</delegate_result>';

  test("a background tool job report renders with the tool label instead of a subagent label", () => {
    const demo = createDemoBackend({ validate: true });
    const ui = render(
      <ClientProvider value={{ client: demo.client, mode: "demo", label: "demo" }}>
        <QueryClientProvider client={createQueryClient()}>
          <TurnMessages view={viewOfTranscript(turn([text("user", "brief"), text("user", toolJobReport)]))} sessionId="s0" />
        </QueryClientProvider>
      </ClientProvider>,
    );
    expect(ui.container.textContent).toContain("Background bash finished");
    expect(ui.container.textContent).not.toContain("Message from Agent");
  });

  test("a steer said before any part comes right after the first message", () => {
    const view = viewOfTranscript(turn([text("user", "brief"), text("user", "How is the progress?"), toolUse, toolResult]));
    expect(view.parts.map((part) => part.kind)).toEqual(["user", "tool"]);
  });
});
