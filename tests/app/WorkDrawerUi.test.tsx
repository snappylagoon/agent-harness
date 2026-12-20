import { afterEach, beforeEach, describe, expect, test } from "bun:test";

// Dom.ts installs happy-dom: it must be evaluated before React DOM and Base UI load (they read `document` at import).
import { cleanup, fireEvent, render, releaseDom, within } from "./Dom";

import type { AgentClient } from "@agent-harness/client-sdk";
import { ClientProvider } from "@agent-harness/app/client/ClientProvider";
import { QueryClientProvider, createQueryClient } from "@agent-harness/app/client/Query";
import { TurnCard } from "@agent-harness/app/features/chat/TurnCard";
import { resetDrawers } from "@agent-harness/app/features/chat/WorkDrawerState";
import type { ToolView } from "@agent-harness/app/feed/Reducer";
import { TurnStage } from "@agent-harness/app/feed/TurnStage";
import type { TurnView } from "@agent-harness/app/feed/TurnView";

// "Working for": ONE closed row while the turn goes, with the spinner and activity inline ("Working for Ns - <activity>") on the active row while running; ONE closed "Worked for" row when it ended
// (docs/APP.md, "Working and Worked for").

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

const page = (turn: TurnView, harnessName: string | null = null) => (
  <ClientProvider value={{ mode: "demo", client, label: "Fake" }}>
    <QueryClientProvider client={createQueryClient()}>
      <TurnCard view={turn} sessionId="s1" isLast={false} busy={false} actions={actions} harnessName={harnessName} />
    </QueryClientProvider>
  </ClientProvider>
);
const draw = (turn: TurnView, harnessName: string | null = null) => render(page(turn, harnessName));

const drawer = (container: HTMLElement) => container.querySelector<HTMLButtonElement>("[data-slot=work-drawer-trigger]");
const drawers = (container: HTMLElement) => [...container.querySelectorAll<HTMLButtonElement>("[data-slot=work-drawer-trigger]")];
const spinner = (container: HTMLElement) => container.querySelector("[data-slot=turn-spinner]");
const activity = (container: HTMLElement) => container.querySelector("[data-slot=work-activity]")?.textContent ?? null;
const spinnerRow = (container: HTMLElement) => container.querySelector("[data-slot=turn-spinner-row]");

// A turn that is working: live, running, no end yet. Its parts say a step, its `tools` say what each call does; by default the one tool already ran.
const working = (change: Partial<TurnView> = {}): TurnView => view({ live: true, state: TurnStage.Running, answerMessageId: null, startedAt: Date.now() - 12_000, endedAt: null, ...change });

describe("a turn that works", () => {
  test("is one closed row: Working for Ns · Thinking is a button, aria-expanded false, and the steps are not in the document", () => {
    const { container, queryByText } = draw(working());
    const trigger = drawer(container);
    expect(trigger).not.toBeNull();
    expect(trigger!.getAttribute("aria-expanded")).toBe("false");
    expect(trigger!.textContent).toBe(container.querySelector("[data-slot=work-header]")?.textContent);
    expect(container.querySelector("[data-slot=work-header]")?.textContent).toMatch(/^Working for \d+s · Thinking$/);
    expect(container.querySelector("[data-slot=work-header]")?.getAttribute("aria-live")).toBe("off");
    expect(container.querySelector("[data-slot=work-header]")?.classList.contains("shimmer")).toBe(true);
    expect(container.querySelector("[data-slot=work-activity]")?.closest("[data-slot=work-header]")?.classList.contains("shimmer")).toBe(true);
    expect(trigger!.querySelector("[data-slot=trace-line]")?.getAttribute("data-status")).toBe("running");
    expect(queryByText("Thought")).toBeNull();
    expect(queryByText(/Ran lookup/)).toBeNull();
    expect(queryByText("First I look around.")).toBeNull();
    // The last text is the answer so far: it is in the working drawer too, until the turn ends.
    expect(queryByText("All done here.")).toBeNull();
    expect(container.querySelector("[data-slot=work-drawer-content]")).toBeNull();
  });

  test("a press opens it into the Work steps region, in part order, and the choice survives a redraw", () => {
    const shown = draw(working());
    fireEvent.click(drawer(shown.container)!);
    expect(drawer(shown.container)!.getAttribute("aria-expanded")).toBe("true");
    const region = shown.getByRole("region", { name: "Work steps" });
    expect(region.closest("[data-slot=work-drawer-content]")).not.toBeNull();
    expect(region.textContent).toContain("Thought");
    expect(region.textContent?.indexOf("First I look around.")).toBeLessThan(region.textContent?.indexOf("Ran lookup") ?? -1);
    expect(region.textContent).toContain("All done here.");
    shown.rerender(page(working({ usage: null })));
    expect(drawer(shown.container)!.getAttribute("aria-expanded")).toBe("true");
    expect(shown.getByRole("region", { name: "Work steps" })).toBeDefined();
  });

  test("the activity lives in the Working for row, and the vanilla spinner row sits underneath without any action", () => {
    const { container } = draw(working());
    const trigger = drawer(container);
    const row = spinnerRow(container);
    expect(trigger).not.toBeNull();
    expect(row).not.toBeNull();
    expect(trigger!.querySelector("[data-slot=turn-spinner]")).toBeNull();
    expect(activity(container)).toBe("Thinking");
    expect(trigger!.textContent).toMatch(/^Working for \d+s · Thinking$/);
    expect(spinner(container)?.closest("[data-slot=turn-spinner-row]")).toBe(row);
    expect(spinner(container)?.closest("[data-slot=message-content]")).not.toBeNull();
    expect(spinner(container)?.closest("[data-slot=message-footer]")).toBeNull();
    expect(spinner(container)?.getAttribute("aria-label")).toBe("Working");
    expect(spinner(container)?.getAttribute("role")).toBe("status");
    expect(row!.textContent).toBe("Working…");
    expect(row!.querySelector("[data-slot=work-activity]")).toBeNull();
  });

  test("before any folded step exists, the vanilla spinner row shows Working… without any action", () => {
    const { container } = draw(working({ parts: [], tools: {} }));
    expect(drawer(container)).toBeNull();
    const row = spinnerRow(container);
    expect(row).not.toBeNull();
    expect(spinner(container)?.getAttribute("aria-label")).toBe("Working");
    expect(activity(container)).toBeNull();
    expect(row!.textContent).toBe("Working…");
  });

  test("a running tool is named in the Working for row while its step stays folded", () => {
    const turn = working({ tools: { c1: tool("c1", { name: "bash", input: { command: "rg -n foo src" }, status: "running", output: null }) } });
    const { container, queryByText } = draw(turn);
    expect(activity(container)).toBe("Running rg -n foo src");
    expect(drawer(container)!.textContent).toMatch(/^Working for \d+s · Running rg -n foo src$/);
    expect(spinnerRow(container)?.textContent).toBe("Working…");
    expect(queryByText(/Ran lookup/)).toBeNull();
    expect(queryByText(/Running bash/)).toBeNull();
  });

  test("two running tools are both named, in part order, joined with a comma", () => {
    const turn = working({
      parts: [
        { kind: "tool", callId: "c1" },
        { kind: "tool", callId: "c2" },
      ],
      tools: {
        c1: tool("c1", { name: "bash", input: { command: "rg -n foo src" }, status: "running", output: null }),
        c2: tool("c2", { name: "file_read", input: { op: "read", path: "src/app.ts" }, status: "running", output: null }),
      },
      answerMessageId: null,
    });
    const { container } = draw(turn);
    expect(activity(container)).toBe("Running rg -n foo src, Reading app.ts");
    expect(spinnerRow(container)?.textContent).toBe("Working…");
  });

  test("the activity on the working header and the vanilla spinner row stay visible when the drawer is open too", () => {
    const { container } = draw(working());
    fireEvent.click(drawer(container)!);
    expect(spinner(container)).not.toBeNull();
    expect(activity(container)).toBe("Thinking");
    expect(spinner(container)!.closest("[data-slot=work-drawer-content]")).toBeNull();
    expect(spinner(container)!.closest("[data-slot=turn-spinner-row]")).toBe(spinnerRow(container));
  });

  test("a call waiting for an approval stays visible while the working steps are collapsed", () => {
    const turn = working({
      state: TurnStage.AwaitingApproval,
      parts: [
        { kind: "tool", callId: "c1" },
        { kind: "tool", callId: "c2" },
      ],
      tools: { c1: tool("c1"), c2: tool("c2", { name: "needs_approval", status: "awaiting_approval", output: null }) },
      answerMessageId: null,
    });
    const { container, getByText, queryByText } = draw(turn);
    expect(drawer(container)!.getAttribute("aria-expanded")).toBe("false");
    expect(drawer(container)!.textContent).toMatch(/^Working for \d+s$/);
    expect(getByText(/needs_approval/)).toBeDefined();
    expect(queryByText(/Ran lookup/)).toBeNull();
    // Waiting for a person: the spinner, activity, and shimmer are not drawn.
    expect(spinner(container)).toBeNull();
    expect(activity(container)).toBeNull();
    expect(container.querySelector("[data-slot=work-header]")?.classList.contains("shimmer")).toBe(false);
  });

  test("two drawers in part order when a steer came between two steps, collapsed until opened", () => {
    const turn = working({
      parts: [
        { kind: "reasoning", text: "weighing it" },
        { kind: "tool", callId: "c1" },
        { kind: "user", message: { messageId: "u2", text: "actually try the other one", attachments: [] } },
        { kind: "tool", callId: "c2" },
        { kind: "text", text: "Settled." },
      ],
      tools: { c1: tool("c1"), c2: tool("c2", { name: "file_read", input: { op: "read", path: "src/app.ts" } }) },
      answerMessageId: null,
    });
    const { container, queryByText } = draw(turn);
    const triggers = drawers(container);
    expect(triggers).toHaveLength(2);
    expect(triggers.every((trigger) => trigger.getAttribute("aria-expanded") === "false")).toBe(true);
    // Earlier chunk shows only the elapsed time; the last (active) chunk appends the activity and shimmers, and the vanilla spinner row sits underneath.
    expect(triggers[0]!.textContent).toMatch(/^Working for \d+s$/);
    expect(triggers[0]!.querySelector("[data-slot=work-header]")?.classList.contains("shimmer")).toBe(false);
    expect(triggers[1]!.textContent).toBe(`${triggers[0]!.textContent} · Thinking`);
    expect(triggers[1]!.querySelector("[data-slot=work-header]")?.classList.contains("shimmer")).toBe(true);
    expect(container.querySelectorAll("[data-slot=turn-spinner]")).toHaveLength(1);
    expect(spinner(container)?.closest("[data-slot=turn-spinner-row]")).toBe(spinnerRow(container));
    // Collapsed: no step and no region in the document.
    expect(queryByText("Thought")).toBeNull();
    expect(queryByText(/Ran lookup/)).toBeNull();
    expect(container.querySelector("[data-slot=work-drawer-content]")).toBeNull();
    // The steer row stays outside both drawers; the steps before it come before it, the steps after it come after it.
    const steer = [...container.querySelectorAll("*")].find((one) => one.childElementCount === 0 && one.textContent === "actually try the other one")!;
    expect(steer).toBeDefined();
    expect(steer.closest("[data-slot=work-drawer]")).toBeNull();
    expect(triggers[0]!.compareDocumentPosition(steer) & Node.DOCUMENT_POSITION_FOLLOWING).not.toBe(0);
    expect(triggers[1]!.compareDocumentPosition(steer) & Node.DOCUMENT_POSITION_PRECEDING).not.toBe(0);
    // One press opens every chunk (one per-turn choice); each region holds its own steps.
    fireEvent.click(triggers[0]!);
    expect(drawers(container).every((trigger) => trigger.getAttribute("aria-expanded") === "true")).toBe(true);
    const regions = [...container.querySelectorAll("[role=region][aria-label='Work steps']")];
    expect(regions).toHaveLength(2);
    expect(regions[0]!.textContent).toContain("Thought");
    expect(regions[0]!.textContent).toContain("Ran lookup");
    expect(regions[0]!.textContent).not.toContain("Ran file_read");
    expect(regions[0]!.textContent).not.toContain("Settled.");
    expect(regions[1]!.textContent).toContain("Ran file_read");
    expect(regions[1]!.textContent).toContain("Settled.");
    expect(regions[1]!.textContent).not.toContain("Ran lookup");
    for (const region of regions) expect(region.contains(steer)).toBe(false);
  });

  test("a call waiting for an approval between two steps is its own node between two drawers", () => {
    const turn = working({
      parts: [
        { kind: "tool", callId: "c1" },
        { kind: "tool", callId: "c2" },
        { kind: "tool", callId: "c3" },
      ],
      tools: {
        c1: tool("c1"),
        c2: tool("c2", { name: "needs_approval", status: "awaiting_approval", output: null }),
        c3: tool("c3", { name: "bash", input: { command: "ls" }, status: "running", output: null }),
      },
      answerMessageId: null,
    });
    const { container, getByText, queryByText } = draw(turn);
    const triggers = drawers(container);
    expect(triggers).toHaveLength(2);
    expect(triggers.every((trigger) => trigger.getAttribute("aria-expanded") === "false")).toBe(true);
    expect(queryByText(/Ran lookup/)).toBeNull();
    expect(queryByText(/Ran bash/)).toBeNull();
    const waiting = getByText(/needs_approval/);
    expect(waiting.closest("[data-slot=work-drawer]")).toBeNull();
    expect(triggers[0]!.compareDocumentPosition(waiting) & Node.DOCUMENT_POSITION_FOLLOWING).not.toBe(0);
    expect(triggers[1]!.compareDocumentPosition(waiting) & Node.DOCUMENT_POSITION_PRECEDING).not.toBe(0);
  });

  test("a preparing turn on an external harness says Waiting for its name, not Working + Thinking", () => {
    const { container } = draw(working({ parts: [], tools: {}, startedAt: null }), "Codex");
    expect(spinner(container)?.getAttribute("aria-label")).toBe("Waiting for Codex");
    expect(activity(container)).toBeNull();
    expect(spinnerRow(container)?.textContent).toBe("Waiting for Codex…");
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

  const ended = (
    <ClientProvider value={{ mode: "demo", client, label: "Fake" }}>
      <QueryClientProvider client={createQueryClient()}>
        <TurnCard view={view()} sessionId="s1" isLast={false} busy={false} actions={actions} />
      </QueryClientProvider>
    </ClientProvider>
  );

  test("a turn that was working and never opened stays closed when it ends", () => {
    const closed = draw(working());
    expect(closed.queryByText("First I look around.")).toBeNull();
    closed.rerender(ended);
    expect(drawer(closed.container)!.getAttribute("aria-expanded")).toBe("false");
    expect(drawer(closed.container)!.textContent).toBe("Worked for 1m 16s");
    expect(closed.queryByText("First I look around.")).toBeNull();
    expect(spinner(closed.container)).toBeNull();
  });

  test("a turn the person opened while it worked keeps its open choice when it ends", () => {
    const opened = draw(working());
    fireEvent.click(drawer(opened.container)!);
    expect(opened.getByText("First I look around.")).toBeDefined();
    opened.rerender(ended);
    // The choice is per turn: the row becomes "Worked for", the person's open choice is kept.
    expect(drawer(opened.container)!.getAttribute("aria-expanded")).toBe("true");
    expect(drawer(opened.container)!.textContent).toBe("Worked for 1m 16s");
    expect(opened.getByText("First I look around.")).toBeDefined();
    expect(spinner(opened.container)).toBeNull();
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
    const { container, getByRole, queryByText } = draw(turn);
    expect(drawer(container)!.getAttribute("aria-expanded")).toBe("false");
    expect(getByRole("button", { name: "Starting Builder" }).getAttribute("title")).toBe("Hide prompt command expansion");
    expect(getByRole("button", { name: "Open sub-agent chat" })).toBeDefined();
    expect(queryByText(/Ran lookup/)).toBeNull();
  });

  test("an open launch keeps its details as adjacent handles arrive out of order", () => {
    const builder = tool("c2", { name: "agent_builder", input: { task: "Build the change" }, status: "running", output: null });
    const explorer = tool("c3", { name: "agent_explorer", input: { task: "Find the fixture" }, status: "running", output: null });
    const explorerHandle = "Started job j2 for agent_explorer. Its session is s3. It runs in the background.";
    const turn = working({
      parts: [{ kind: "tool", callId: "c1" }, { kind: "tool", callId: "c2" }, { kind: "tool", callId: "c3" }],
      tools: { c1: tool("c1"), c2: builder, c3: explorer },
    });
    const shown = draw(turn);
    fireEvent.click(shown.getByRole("button", { name: "Start Explorer" }));
    expect(shown.getByText(/Find the fixture/)).toBeDefined();

    const secondLinked = { ...turn, tools: { ...turn.tools, c3: { ...explorer, status: "succeeded", output: explorerHandle } } } satisfies TurnView;
    shown.rerender(page(secondLinked));
    expect(shown.getByRole("button", { name: "Starting Explorer", expanded: true })).toBeDefined();
    expect(shown.getByText(explorerHandle)).toBeDefined();

    shown.rerender(page({ ...secondLinked, tools: { ...secondLinked.tools, c2: { ...builder, status: "succeeded", output: handle } } }));
    const group = shown.getByRole("button", { name: /^Started 2 subagents/, expanded: true });
    const rows = [...shown.container.querySelectorAll<HTMLElement>("[data-slot=subagent-row]")];
    expect(rows.map((row) => row.dataset.session)).toEqual(["s2", "s3"]);
    expect(within(rows[0]!).getByRole("button", { name: "Starting Builder", expanded: false })).toBeDefined();
    const explorerRow = within(rows[1]!);
    expect(explorerRow.getByText(/Find the fixture/)).toBeDefined();
    expect(explorerRow.getByText(explorerHandle)).toBeDefined();
    expect(drawer(shown.container)!.getAttribute("aria-expanded")).toBe("false");
    fireEvent.click(group);
    expect(group.getAttribute("aria-expanded")).toBe("false");
    fireEvent.click(group);
    expect(shown.getByRole("button", { name: "Starting Explorer", expanded: true })).toBeDefined();
  });

  test.each([["open", true], ["collapsed", false]] as const)("an explicitly %s launch group survives a preceding handle", (_choice, open) => {
    const builder = tool("c2", { name: "agent_builder", status: "running", output: null });
    const explorerHandle = "Started job j2 for agent_explorer. Its session is s3. It runs in the background.";
    const reviewerHandle = "Started job j3 for agent_reviewer. Its session is s4. It runs in the background.";
    const turn = working({
      parts: ["c2", "c3", "c4"].map((callId) => ({ kind: "tool", callId })),
      tools: {
        c2: builder,
        c3: tool("c3", { name: "agent_explorer", input: { task: "Find the fixture" }, output: explorerHandle }),
        c4: tool("c4", { name: "agent_reviewer", output: reviewerHandle }),
      },
    });
    const shown = draw(turn);
    const group = (count: number) => shown.getByRole("button", { name: new RegExp(`^Started ${count} subagents`) });
    fireEvent.click(group(2));
    if (!open) {
      fireEvent.click(shown.getByRole("button", { name: "Starting Explorer" }));
      fireEvent.click(group(2));
    }

    shown.rerender(page({ ...turn, tools: { ...turn.tools, c2: { ...builder, status: "succeeded", output: handle } } }));

    expect(group(3).getAttribute("aria-expanded")).toBe(String(open));
    if (!open) {
      expect(shown.queryByRole("button", { name: "Open sub-agent chat" })).toBeNull();
      fireEvent.click(group(3));
    }
    const rows = [...shown.container.querySelectorAll<HTMLElement>("[data-slot=subagent-row]")];
    expect(rows.map((row) => row.dataset.session)).toEqual(["s2", "s3", "s4"]);
    const explorer = within(rows[1]!);
    if (!open) expect(explorer.getByText(explorerHandle)).toBeDefined();
    const location = window.location.href;
    try {
      fireEvent.click(explorer.getByRole("button", { name: "Open sub-agent chat" }));
      expect(window.location.hash).toBe("#/sessions/s3");
    } finally {
      window.history.replaceState(null, "", location);
    }
  });

  test("a linked launch opens its own chat without changing its disclosure", () => {
    const turn = view({
      parts: [{ kind: "tool", callId: "c2" }],
      tools: { c2: tool("c2", { name: "agent_builder", input: { task: "Build the change" }, output: handle }) },
    });
    const shown = draw(turn);
    const trigger = shown.getByRole("button", { name: "Starting Builder" });
    fireEvent.click(trigger);
    const location = window.location.href;
    try {
      fireEvent.click(shown.getByRole("button", { name: "Open sub-agent chat" }));
      expect(window.location.hash).toBe("#/sessions/s2");
      expect(trigger.getAttribute("aria-expanded")).toBe("true");
    } finally {
      window.history.replaceState(null, "", location);
    }
  });

  test("an agent utility keeps its disclosure and error outside the closed drawer", () => {
    const turn = view({
      parts: [{ kind: "tool", callId: "c1" }, { kind: "tool", callId: "c2" }],
      tools: {
        c1: tool("c1"),
        c2: tool("c2", { name: "agent_message", input: { to: "s2", text: "Please review" }, status: "failed", isError: true, output: "The agent is unavailable." }),
      },
    });
    const { getByRole, getByText } = draw(turn);
    const trigger = getByRole("button", { name: "Send agent message" });
    expect(trigger.closest("[data-slot=work-drawer]")).toBeNull();
    expect(trigger.querySelector("[data-tool-icon=alert]")).not.toBeNull();
    expect(trigger.getAttribute("aria-description")).toBe("failed");
    expect(trigger.querySelector("[data-slot=trace-line]")?.getAttribute("data-status")).toBeNull();
    fireEvent.click(trigger);
    expect(getByText(/Please review/)).toBeDefined();
    expect(getByText("The agent is unavailable.")).toBeDefined();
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
