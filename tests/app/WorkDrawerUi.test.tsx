import { afterEach, beforeEach, describe, expect, test } from "bun:test";

// Dom.ts installs happy-dom: it must be evaluated before React DOM and Base UI load (they read `document` at import).
import { cleanup, fireEvent, render, releaseDom } from "./Dom";

import type { AgentClient } from "@agent-harness/client-sdk";
import { ClientProvider } from "@agent-harness/app/client/ClientProvider";
import { QueryClientProvider, createQueryClient } from "@agent-harness/app/client/Query";
import { TurnCard } from "@agent-harness/app/features/chat/TurnCard";
import { resetDrawers } from "@agent-harness/app/features/chat/WorkDrawerState";
import type { ToolView } from "@agent-harness/app/feed/Reducer";
import { TurnStage } from "@agent-harness/app/feed/TurnStage";
import type { TurnView } from "@agent-harness/app/feed/TurnView";

// "Working for" while the turn goes, ONE closed "Worked for" row when it ended (docs/APP.md, "Working and Worked for").

releaseDom();
beforeEach(resetDrawers);
afterEach(cleanup);

const tool = (callId: string, change: Partial<ToolView> = {}): ToolView => ({ callId, toolUseId: callId, name: "lookup", input: {}, status: "succeeded", output: "ok", isError: false, askId: null, access: null, decidedBy: null, reason: null, ...change });
const handle = "Started job j1 for agent_builder. Its session is s2. It runs in the background.";

const view = (change: Partial<TurnView> = {}): TurnView => ({
  turnId: "t1",
  state: TurnStage.FinalAnswer,
  live: false,
  userText: "hello",
  userMessages: [{ messageId: null, text: "hello", attachments: [] }],
  attachments: [],
  trigger: null,
  jobId: null,
  delegateResults: [],
  parts: [
    { kind: "reasoning", text: "weighing it" },
    { kind: "text", text: "First I look around." },
    { kind: "tool", callId: "c1" },
    { kind: "text", text: "All done here." },
  ],
  tools: { c1: tool("c1") },
  streaming: "",
  reasoning: "",
  error: null,
  retrying: null,
  usage: null,
  model: null,
  answerMessageId: "m1",
  userMessageId: "u1",
  separators: [],
  skillLoads: [],
  skillChecks: [],
  startedAt: 1_000,
  endedAt: 77_000,
  ...change,
});
const actions = { onCancel: () => undefined, onRetry: () => undefined, onRegenerate: () => undefined, onEdit: () => undefined, onBranch: () => undefined, onShowTimeline: () => undefined };
const client = { sessions: { turnChanges: { list: async () => ({ turns: [] }) } } } as unknown as AgentClient;

const draw = (turn: TurnView) =>
  render(
    <ClientProvider value={{ mode: "demo", client, label: "Fake" }}>
      <QueryClientProvider client={createQueryClient()}>
        <TurnCard view={turn} sessionId="s1" isLast={false} busy={false} actions={actions} />
      </QueryClientProvider>
    </ClientProvider>,
  );

const drawer = (container: HTMLElement) => container.querySelector<HTMLButtonElement>("[data-slot=work-drawer-trigger]");

describe("a turn that works", () => {
  test("shows Working for, its steps and the spinner row", () => {
    const { container, getByText } = draw(view({ live: true, state: TurnStage.Running, answerMessageId: null, startedAt: Date.now() - 12_000, endedAt: null }));
    expect(container.querySelector("[data-slot=work-header]")?.textContent).toMatch(/^Working for \d+s$/);
    expect(container.querySelector("[data-slot=work-header]")?.getAttribute("aria-live")).toBe("off");
    expect(getByText("Thought")).toBeDefined();
    expect(container.querySelector("[data-slot=turn-spinner]")?.getAttribute("aria-label")).toBe("Working");
    expect(drawer(container)).toBeNull();
  });
});

describe("a turn that ended", () => {
  test("is one closed row; the final message is out, the steps are not in the document", () => {
    const { container, queryByText, getByText } = draw(view());
    const trigger = drawer(container)!;
    expect(trigger.textContent).toBe("Worked for 1m 16s");
    expect(trigger.getAttribute("aria-expanded")).toBe("false");
    expect(getByText("All done here.")).toBeDefined();
    expect(queryByText("First I look around.")).toBeNull();
    expect(queryByText("Thought")).toBeNull();
    expect(queryByText(/Ran lookup/)).toBeNull();
    expect(container.querySelector("[data-slot=turn-spinner]")).toBeNull();
    expect(container.querySelector("[data-slot=work-header]")).toBeNull();
  });

  test("opens on a press and shows the steps in order, in a labelled region", () => {
    const { container, getByText, getByRole } = draw(view());
    fireEvent.click(drawer(container)!);
    expect(drawer(container)!.getAttribute("aria-expanded")).toBe("true");
    const region = getByRole("region", { name: "Work steps" });
    expect(region.textContent).toContain("Thought");
    expect(region.textContent?.indexOf("First I look around.")).toBeLessThan(region.textContent?.indexOf("Ran lookup") ?? -1);
    expect(getByText("All done here.").closest("[role=region]")).toBeNull();
  });

  test("keeps the person's choice when the card draws again", () => {
    const first = draw(view());
    fireEvent.click(drawer(first.container)!);
    first.rerender(
      <ClientProvider value={{ mode: "demo", client, label: "Fake" }}>
        <QueryClientProvider client={createQueryClient()}>
          <TurnCard view={view({ usage: null, error: null })} sessionId="s1" isLast={false} busy={false} actions={actions} />
        </QueryClientProvider>
      </ClientProvider>,
    );
    expect(drawer(first.container)!.getAttribute("aria-expanded")).toBe("true");
  });

  test("a turn that was working closes its steps when it ends", () => {
    const working = view({ live: true, state: TurnStage.Running, answerMessageId: null, endedAt: null });
    const shown = draw(working);
    expect(shown.queryByText("First I look around.")).not.toBeNull();
    shown.rerender(
      <ClientProvider value={{ mode: "demo", client, label: "Fake" }}>
        <QueryClientProvider client={createQueryClient()}>
          <TurnCard view={view()} sessionId="s1" isLast={false} busy={false} actions={actions} />
        </QueryClientProvider>
      </ClientProvider>,
    );
    expect(drawer(shown.container)!.getAttribute("aria-expanded")).toBe("false");
    expect(shown.queryByText("First I look around.")).toBeNull();
  });

  test("a sub-agent row stays outside the closed drawer", () => {
    const turn = view({
      parts: [
        { kind: "tool", callId: "c1" },
        { kind: "tool", callId: "c2" },
        { kind: "text", text: "Delegated." },
      ],
      tools: { c1: tool("c1"), c2: tool("c2", { name: "agent_builder", input: { task: "Hide prompt command expansion" }, output: handle }) },
    });
    const { container, getByText, queryByText } = draw(turn);
    expect(drawer(container)!.getAttribute("aria-expanded")).toBe("false");
    expect(getByText(/Hide prompt command expansion/)).toBeDefined();
    expect(queryByText(/Ran lookup/)).toBeNull();
  });

  test("a call waiting for an approval stays visible", () => {
    const turn = view({
      state: TurnStage.Canceled,
      parts: [
        { kind: "tool", callId: "c1" },
        { kind: "tool", callId: "c2" },
      ],
      tools: { c1: tool("c1"), c2: tool("c2", { name: "needs_approval", status: "awaiting_approval", output: null }) },
      answerMessageId: null,
    });
    const { container, getByText } = draw(turn);
    expect(drawer(container)).not.toBeNull();
    expect(getByText(/needs_approval/)).toBeDefined();
  });

  test.each([
    ["only an answer", { parts: [{ kind: "text", text: "Just this." }] as TurnView["parts"], tools: {} }],
    ["a failure before any step", { parts: [] as TurnView["parts"], tools: {}, state: TurnStage.Failed, error: "boom", answerMessageId: null }],
  ])("%s has no drawer", (_name, change) => {
    expect(drawer(draw(view(change)).container)).toBeNull();
  });

  test("the error of a failed turn stays outside the drawer", () => {
    const { container, getByText } = draw(view({ state: TurnStage.Failed, error: "boom", answerMessageId: null }));
    expect(drawer(container)).not.toBeNull();
    expect(getByText("boom").closest("[data-slot=work-drawer]")).toBeNull();
  });

  test("a turn with no clock says Worked", () => {
    expect(drawer(draw(view({ startedAt: null, endedAt: null })).container)!.textContent).toBe("Worked");
  });
});
