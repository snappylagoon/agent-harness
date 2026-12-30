import { afterEach, beforeEach, describe, expect, test } from "bun:test";

import { cleanup, fireEvent, render, releaseDom, waitFor, within } from "./Dom";

import type { AgentClient } from "@agent-harness/client-sdk";
import { ClientProvider } from "@agent-harness/app/client/ClientProvider";
import { QueryClientProvider, createQueryClient } from "@agent-harness/app/client/Query";
import { TurnCard } from "@agent-harness/app/features/chat/TurnCard";
import { resetDrawers } from "@agent-harness/app/features/chat/WorkDrawerState";
import { PartStatus } from "@agent-harness/app/feed/Reducer";
import type { ToolView } from "@agent-harness/app/feed/Reducer";
import { TurnStage } from "@agent-harness/app/feed/TurnStage";
import { WORKING_TONE } from "@agent-harness/app/features/activity/Tone";
import { LiveTurnPhase } from "@agent-harness/app/feed/TurnStatus";
import type { TurnView } from "@agent-harness/app/feed/TurnView";


releaseDom();
beforeEach(resetDrawers);
afterEach(cleanup);

const tool = (callId: string, change: Partial<ToolView> = {}): ToolView => ({ callId, toolUseId: callId, name: "lookup", input: {}, status: "succeeded", output: "ok", isError: false, askId: undefined, access: undefined, decidedBy: undefined, reason: undefined, ...change });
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
  assignmentResults: [],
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
  startedAt: 1_000,
  endedAt: 77_000,
  ...change,
});
const actions = { onCancel: () => undefined, onRegenerate: () => undefined, onEdit: () => undefined, onBranch: () => undefined, onShowTimeline: () => undefined };
const client = { sessions: { turnChanges: { list: async () => ({ turns: [] }) } } } as unknown as AgentClient;

const page = (turn: TurnView, harnessName: string | null = null, agentClient = client) => (
  <ClientProvider value={{ mode: "demo", client: agentClient, label: "Fake" }}>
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

const working = (change: Partial<TurnView> = {}): TurnView => view({ live: true, state: TurnStage.Running, answerMessageId: null, startedAt: Date.now() - 12_000, endedAt: null, ...change });

describe("a turn that works", () => {
  test("is one closed row: Working for Ns · Thinking is a button, aria-expanded false, and the steps are not in the document", () => {
    const { container, queryByText } = draw(working());
    const trigger = drawer(container);
    expect(trigger).not.toBeNull();
    expect(trigger!.getAttribute("aria-expanded")).toBe("false");
    expect(trigger!.textContent).toBe(container.querySelector("[data-slot=work-header]")!.textContent);
    expect(container.querySelector("[data-slot=work-header]")?.textContent).toMatch(/^Working for \d+s · Thinking$/);
    expect(container.querySelector("[data-slot=work-header]")?.getAttribute("aria-live")).toBe("off");
    expect(container.querySelector("[data-slot=work-header]")?.classList.contains("shimmer")).toBe(true);
    expect(container.querySelector("[data-slot=work-activity]")?.closest("[data-slot=work-header]")?.classList.contains("shimmer")).toBe(true);
    expect(trigger!.querySelector("[data-slot=trace-line]")?.getAttribute("data-status")).toBe("running");
    expect(queryByText("Thought")).toBeNull();
    expect(queryByText(/Ran lookup/)).toBeNull();
    expect(queryByText("First I look around.")).toBeNull();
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

  test("an opened thought is drawn as Markdown", () => {
    const { container, getByRole, getByText } = draw(working({ parts: [{ kind: "reasoning", text: "**Checking** the `journal`" }], tools: {} }));
    fireEvent.click(drawer(container)!);
    fireEvent.click(getByRole("button", { name: "Thought" }));
    expect(getByText("Checking").tagName).toBe("STRONG");
    expect(getByText("journal").tagName).toBe("CODE");
  });

  test("the spinner is the last item inside the expanded working drawer", () => {
    const { container } = draw(working());
    const trigger = drawer(container)!;
    expect(spinner(container)).toBeNull();
    fireEvent.click(trigger);
    const row = spinnerRow(container);
    expect(row?.closest("[data-slot=work-drawer-content] [role=region]")?.lastElementChild).toBe(row);
    expect(spinner(container)?.getAttribute("aria-label")).toBe("Working");
    expect(spinner(container)?.getAttribute("role")).toBe("status");
    expect(spinner(container)?.querySelector('[data-pattern="helix"][aria-hidden="true"]')).not.toBeNull();
    expect(row?.textContent).toBe("Working…");
    fireEvent.click(trigger);
    expect(spinner(container)).toBeNull();
  });

  test("a running tool is named in the Working for row while its step stays folded", () => {
    const turn = working({ tools: { c1: tool("c1", { name: "bash", input: { command: "rg -n foo src" }, status: "running", output: null }) } });
    const { container, queryByText } = draw(turn);
    expect(activity(container)).toBe("Running rg -n foo src");
    expect(drawer(container)!.textContent).toMatch(/^Working for \d+s · Running rg -n foo src$/);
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
    expect(spinner(container)).toBeNull();
    expect(activity(container)).toBeNull();
    expect(container.querySelector("[data-slot=work-header]")?.classList.contains("shimmer")).toBe(false);
  });

  test("a steer separates two work drawers that open independently", () => {
    const turn = working({
      parts: [
        { kind: "reasoning", text: "weighing it" },
        { kind: "tool", callId: "c1" },
        { kind: "user", status: PartStatus.Done, message: { messageId: "u2", text: "actually try the other one", attachments: [] } },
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
    expect(triggers[0]!.textContent).toMatch(/^Working for \d+s$/);
    expect(triggers[0]!.querySelector("[data-slot=work-header]")?.classList.contains("shimmer")).toBe(false);
    expect(triggers[1]!.textContent).toBe(`${triggers[0]!.textContent} · Thinking`);
    expect(triggers[1]!.querySelector("[data-slot=work-header]")?.classList.contains("shimmer")).toBe(true);
    expect(queryByText("Thought")).toBeNull();
    expect(queryByText(/Ran lookup/)).toBeNull();
    expect(container.querySelector("[data-slot=work-drawer-content]")).toBeNull();
    const steer = [...container.querySelectorAll("*")].find((one) => one.childElementCount === 0 && one.textContent === "actually try the other one")!;
    expect(steer).toBeDefined();
    expect(steer.closest("[data-slot=work-drawer]")).toBeNull();
    expect(triggers[0]!.compareDocumentPosition(steer) & Node.DOCUMENT_POSITION_FOLLOWING).not.toBe(0);
    expect(triggers[1]!.compareDocumentPosition(steer) & Node.DOCUMENT_POSITION_PRECEDING).not.toBe(0);
    fireEvent.click(triggers[0]!);
    expect(drawers(container).map((trigger) => trigger.getAttribute("aria-expanded"))).toEqual(["true", "false"]);
    fireEvent.click(triggers[1]!);
    const regions = [...container.querySelectorAll("[role=region][aria-label='Work steps']")];
    expect(regions).toHaveLength(2);
    expect(regions[0]!.contains(spinner(container))).toBe(false);
    expect(regions[1]!.lastElementChild).toBe(spinnerRow(container));
    expect(spinnerRow(container)).not.toBeNull();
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
    fireEvent.click(drawer(container)!);
    expect(spinner(container)?.getAttribute("aria-label")).toBe("Waiting for Codex");
    expect(activity(container)).toBeNull();
    expect(spinnerRow(container)?.textContent).toBe("Waiting for Codex…");
  });
});

describe("a turn that ended", () => {
  test.each([
    ["launch", "launch-call"],
    ["follow-up", null],
  ] as const)("a %s report shows the model, tokens and time of its producing turn", async (_kind, callId) => {
    const reportId = callId === null ? "follow-up-turn" : "launch-job";
    const turn = { model: "test:review-model", inputTokens: 1100, outputTokens: 100, durationMs: 65_000, endedAt: "2026-12-20T13:51:00Z" };
    const lookups: unknown[] = [];
    const agentClient = {
      sessions: {
        ...client.sessions,
        timelines: async () => ({ items: [{ id: "branch", parentTimelineId: "root" }, { id: "root", parentTimelineId: null }] }),
        transcript: async (params: unknown) => { lookups.push(params); return { items: [{ turn }] }; },
      },
      turns: { get: async (params: unknown) => { lookups.push(params); return { turn }; } },
    } as unknown as AgentClient;
    const report = { job_id: reportId, call_id: callId, session_id: "s2", status: "done", issue: null, summary: "Review complete.", text: "Review complete." } as const;
    const shown = render(page(view({ assignmentResults: [report] }), null, agentClient));
    const detail = await waitFor(() => shown.getByText(/review-model · 1\.2k tokens/));
    expect(detail.textContent).toMatch(/· 1m 5s$/);
    expect(lookups).toEqual([callId === null ? { sessionId: "s2", turnId: reportId } : { sessionId: "s2", timelineId: "root", limit: 1, lean: true, tail: 1 }]);
  });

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
    expect(drawer(opened.container)!.getAttribute("aria-expanded")).toBe("true");
    expect(drawer(opened.container)!.textContent).toBe("Worked for 1m 16s");
    expect(opened.getByText("First I look around.")).toBeDefined();
    expect(spinner(opened.container)).toBeNull();
  });

  test("a subagent row stays outside the closed drawer", () => {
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
    const working = container.querySelector('[data-slot="session-working"]')!;
    expect(working.querySelector('[data-slot="activity-dots"]')).not.toBeNull();
    expect(working.className).toContain(WORKING_TONE);
    expect(getByRole("button", { name: "Open subagent chat" })).toBeDefined();
    expect(queryByText(/Ran lookup/)).toBeNull();
  });

  test("an open launch keeps its details across reasoning as handles arrive out of order", () => {
    const builder = tool("c2", { name: "agent_builder", input: { task: "Build the change" }, status: "running", output: null });
    const explorer = tool("c3", { name: "agent_explorer", input: { task: "Find the fixture" }, status: "running", output: null });
    const explorerHandle = "Started job j2 for agent_explorer. Its session is s3. It runs in the background.";
    const turn = working({
      parts: [{ kind: "tool", callId: "c1" }, { kind: "tool", callId: "c2" }, { kind: "reasoning", text: "Check the fixture too." }, { kind: "tool", callId: "c3" }],
      tools: { c1: tool("c1"), c2: builder, c3: explorer },
    });
    const shown = draw(turn);
    fireEvent.click(shown.getByRole("button", { name: "Start Explorer" }));
    expect(shown.getByText(/Find the fixture/)).toBeDefined();

    const secondLinked = { ...turn, tools: { ...turn.tools, c3: { ...explorer, status: "succeeded", output: explorerHandle } } } satisfies TurnView;
    shown.rerender(page(secondLinked));
    expect(shown.getByRole("button", { name: "Starting Explorer", expanded: true })).toBeDefined();
    expect(shown.getByText("Find the fixture")).toBeDefined();
    expect(shown.queryByText(explorerHandle)).toBeNull();

    shown.rerender(page({ ...secondLinked, tools: { ...secondLinked.tools, c2: { ...builder, status: "succeeded", output: handle } } }));
    const group = shown.getByRole("button", { name: /^Started 2 subagents/, expanded: true });
    expect(group.querySelector('[data-slot="session-working"] [data-slot="activity-dots"]')).not.toBeNull();
    const rows = [...shown.container.querySelectorAll<HTMLElement>("[data-slot=subagent-row]")];
    expect(rows.map((row) => row.dataset.session)).toEqual(["s2", "s3"]);
    expect(within(rows[0]!).getByRole("button", { name: "Starting Builder", expanded: false })).toBeDefined();
    const explorerRow = within(rows[1]!);
    expect(explorerRow.getByText(/Find the fixture/)).toBeDefined();
    expect(explorerRow.queryByText(explorerHandle)).toBeNull();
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
      expect(shown.queryByRole("button", { name: "Open subagent chat" })).toBeNull();
      fireEvent.click(group(3));
    }
    const rows = [...shown.container.querySelectorAll<HTMLElement>("[data-slot=subagent-row]")];
    expect(rows.map((row) => row.dataset.session)).toEqual(["s2", "s3", "s4"]);
    const explorer = within(rows[1]!);
    if (!open) expect(explorer.getByText("Find the fixture")).toBeDefined();
    const location = window.location.href;
    try {
      fireEvent.click(explorer.getByRole("button", { name: "Open subagent chat" }));
      expect(window.location.hash).toBe("#/sessions/s3");
    } finally {
      window.history.replaceState(null, "", location);
    }
  });

  test("an inline report uses the launch name before the child list loads", () => {
    const launch = tool("launch", { name: "agent_builder", input: { name: "API-QA", task: "Check API" }, output: handle });
    const report = { job_id: "j1", call_id: "launch", session_id: "s2", status: "done", issue: null, summary: "OK", text: "OK" } as const;
    const shown = draw(view({
      tools: { launch }, assignmentResults: [report],
      parts: [{ kind: "tool", callId: "launch" }, { kind: "report", status: PartStatus.Done, results: [report] }],
    }));
    expect(shown.getByRole("button", { name: "Message from API-QA" })).toBeDefined();
  });

  test("a linked launch keeps the Markdown brief when its agent reports a reply", () => {
    const launch = tool("launch", { name: "agent_builder", input: { issue: 12, task: "## Build the change", model: "test:hidden" }, output: handle });
    const turn = view({ parts: [{ kind: "tool", callId: "launch" }], tools: { launch } });
    const shown = draw(turn);
    fireEvent.click(shown.getByRole("button", { name: "Starting Builder" }));
    const report = { job_id: "j1", call_id: "launch", session_id: null, status: "done", issue: 12, summary: "Build complete.", text: "**Build complete.**" } as const;
    shown.rerender(page({ ...turn, parts: [...turn.parts, { kind: "report", status: PartStatus.Done, results: [report] }] }));

    const launchRow = shown.getByRole("button", { name: "Starting Builder" }).closest<HTMLElement>("[data-slot=subagent-row]")!;
    const brief = within(launchRow);
    expect(brief.getByRole("heading", { name: "Build the change" })).toBeDefined();
    expect(brief.getByText("Issue #12").tagName).toBe("STRONG");
    expect(brief.queryByText("Build complete.")).toBeNull();
    expect(launchRow.querySelector("pre")).toBeNull();

    const reply = shown.getByText("Build complete.");
    expect(reply.closest("[data-kind=message]")).not.toBeNull();
    expect(launchRow.compareDocumentPosition(reply) & Node.DOCUMENT_POSITION_FOLLOWING).not.toBe(0);
  });

  test.each([
    ["a foreground reply", "succeeded", false, "**Review complete.** (subagent session s2)"],
    ["a background handle without a session", "succeeded", false, "Started job j1 for agent_auditor. It runs in the background."],
    ["a launch error", "succeeded", true, "The auditor was unavailable."],
    ["a denied launch", "denied", false, "Permission denied."],
  ] as const)("a catalog launch with %s renders only the appropriate result", (_case, status, isError, output) => {
    const launch = tool("launch", { name: "agent_auditor", input: { task: "## Audit the change" }, status, isError, output });
    const shown = draw(view({ parts: [{ kind: "tool", callId: "launch" }], tools: { launch } }));
    const trigger = shown.getByRole("button", { name: "Start Auditor" });
    fireEvent.click(trigger);
    const row = trigger.closest<HTMLElement>("[data-tool]")!;
    const details = within(row);
    expect(details.getByRole("heading", { name: "Audit the change" })).toBeDefined();
    expect(details.queryByText(/Issue #/)).toBeNull();
    if (isError || status === "denied") {
      expect(details.getByText("Error")).toBeDefined();
      expect(details.getByText(output)).toBeDefined();
    } else {
      expect(details.queryByText(output)).toBeNull();
      expect(row.querySelector("pre")).toBeNull();
    }
    const reply = shown.queryByText("Review complete.");
    if (output.startsWith("**")) {
      expect(reply?.tagName).toBe("STRONG");
      expect(row.compareDocumentPosition(reply!) & Node.DOCUMENT_POSITION_FOLLOWING).not.toBe(0);
      expect(shown.getByText("Message from Auditor")).toBeDefined();
      expect(shown.queryByText(/subagent session s2/)).toBeNull();
    } else {
      expect(reply).toBeNull();
      expect(shown.queryByText("Message from Auditor")).toBeNull();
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
      fireEvent.click(shown.getByRole("button", { name: "Open subagent chat" }));
      expect(window.location.hash).toBe("#/sessions/s2");
      expect(trigger.getAttribute("aria-expanded")).toBe("true");
    } finally {
      window.history.replaceState(null, "", location);
    }
  });

  test.each(["j1", "s2"])("a message to %s uses the assigned name verbatim", (to) => {
    const turn = view({
      parts: [{ kind: "tool", callId: "launch" }, { kind: "tool", callId: "send" }],
      tools: {
        launch: tool("launch", { name: "agent_start", input: { agents: [{ agent: "builder", name: "iOS-QA", task: "Check" }] }, output: handle }),
        send: tool("send", { name: "agent_message", input: { to, text: "Please review" } }),
      },
    });
    expect(draw(turn).getByRole("button", { name: "Send message to iOS-QA" })).toBeDefined();
  });

  test("an agent utility keeps its disclosure and error outside the closed drawer", () => {
    const turn = view({
      parts: [{ kind: "tool", callId: "c1" }, { kind: "tool", callId: "launch" }, { kind: "tool", callId: "c2" }],
      tools: {
        c1: tool("c1"),
        launch: tool("launch", { name: "agent_builder", output: handle }),
        c2: tool("c2", { name: "agent_message", input: { to: "j1", text: "Please review" }, status: "failed", isError: true, output: "The agent is unavailable." }),
      },
    });
    const { getByRole, getByText } = draw(turn);
    const trigger = getByRole("button", { name: "Send message to Builder" });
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

describe("how the bar reads when a turn ends or is stopped", () => {
  test.each([
    ["answered", TurnStage.FinalAnswer, "Worked for 1m 16s"],
    ["canceled", TurnStage.Canceled, "Interrupted after 1m 16s"],
    ["failed", TurnStage.Failed, "Failed after 1m 16s"],
    ["timed out", TurnStage.TimedOut, "Failed after 1m 16s"],
    ["out of budget", TurnStage.Exhausted, "Failed after 1m 16s"],
  ])("a %s turn", (_name, state, text) => {
    expect(drawer(draw(view({ state })).container)!.textContent).toBe(text);
  });

  test("a stop in flight names Stopping in the running row", () => {
    expect(activity(draw(working({ cancelling: true })).container)).toBe("Stopping");
  });

  test("a model retry is named in the running row", () => {
    expect(activity(draw(working({ retrying: "rate limited" })).container)).toBe("Rate limited");
  });

  test("a running turn with no start time shows no length instead of restarting at 0s", () => {
    expect(drawer(draw(working({ startedAt: null })).container)!.textContent).toMatch(/^Working/);
    expect(drawer(draw(working({ startedAt: null })).container)!.textContent).not.toMatch(/\d+s/);
  });
});

describe("LiveTurnPhase headers and spinners", () => {
  test.each([
    ["CreatingSession", LiveTurnPhase.CreatingSession, null, "Creating session", "Creating session…", "Creating session"],
    ["PreparingRequest", LiveTurnPhase.PreparingRequest, null, "Preparing request", "Preparing request…", "Preparing request"],
    ["StartingAgent (built-in)", LiveTurnPhase.StartingAgent, null, "Starting agent", "Starting agent…", "Starting agent"],
    ["StartingAgent (external harness)", LiveTurnPhase.StartingAgent, "Codex", "Starting Codex", "Waiting for Codex…", "Waiting for Codex"],
  ] as const)("%s shows bare phase copy without Working for 0s", (_name, phase, harness, header, spinnerText, spinnerAria) => {
    const { container } = draw(working({ parts: [], tools: {}, phase, startedAt: Date.now() }), harness);
    expect(drawer(container)!.textContent).toBe(header);
    expect(activity(container)).toBeNull();
    fireEvent.click(drawer(container)!);
    expect(spinnerRow(container)?.textContent).toBe(spinnerText);
    expect(spinner(container)?.getAttribute("aria-label")).toBe(spinnerAria);
  });

  test("Working with loopActivity surfaces pre-model operation before first output", () => {
    const { container } = draw(working({ parts: [], tools: {}, phase: LiveTurnPhase.Working, loopActivity: "Selecting tools" }));
    expect(drawer(container)!.textContent).toMatch(/^Working for \d+s · Selecting tools$/);
    expect(activity(container)).toBe("Selecting tools");
  });

  test("FinalAnswer shows Final answer with elapsed duration and matching spinner", () => {
    const { container } = draw(working({ parts: [], tools: {}, streaming: "Drafting reply", phase: LiveTurnPhase.FinalAnswer }));
    expect(drawer(container)!.textContent).toMatch(/^Final answer · \d+s$/);
    fireEvent.click(drawer(container)!);
    expect(spinnerRow(container)?.textContent).toBe("Final answer…");
    expect(spinner(container)?.getAttribute("aria-label")).toBe("Final answer");
  });

  test("Finishing stays live even after turn.ended sets FinalAnswer stage, then settles to Worked for Ns once live is false", () => {
    const startedAt = Date.now() - 76_000;
    const endedAt = startedAt + 76_000;
    const finishing = working({
      state: TurnStage.FinalAnswer,
      live: true,
      phase: LiveTurnPhase.Finishing,
      startedAt,
      endedAt,
    });
    const shown = draw(working({ startedAt, phase: LiveTurnPhase.FinalAnswer }));
    fireEvent.click(drawer(shown.container)!);
    expect(spinner(shown.container)?.className).toContain(WORKING_TONE);
    const activeDots = spinner(shown.container)?.firstElementChild;
    shown.rerender(page(finishing));
    expect(drawer(shown.container)!.textContent).toMatch(/^Finishing · 1m 1\ds$/);
    expect(shown.container.querySelector("[data-slot=work-header]")?.classList.contains("shimmer")).toBe(true);
    expect(spinner(shown.container)?.className).toContain("text-muted-foreground");
    expect(spinner(shown.container)?.firstElementChild).not.toBe(activeDots);
    expect(spinnerRow(shown.container)?.textContent).toBe("Finishing…");

    shown.rerender(page({ ...finishing, live: false }));
    expect(drawer(shown.container)!.textContent).toBe("Worked for 1m 16s");
    expect(spinnerRow(shown.container)).toBeNull();
  });

  test("a plain-text turn shows Final answer and Finishing while live, then collapses when settled", () => {
    const startedAt = Date.now() - 12_000;
    const endedAt = startedAt + 12_000;
    const plain = {
      parts: [{ kind: "text", text: "Just an answer." }] as TurnView["parts"],
      tools: {},
      startedAt,
      endedAt,
    };
    const shown = draw(working({ ...plain, phase: LiveTurnPhase.FinalAnswer }));
    expect(drawer(shown.container)!.textContent).toMatch(/^Final answer · \d+s$/);

    shown.rerender(page(working({ ...plain, state: TurnStage.FinalAnswer, phase: LiveTurnPhase.Finishing })));
    expect(drawer(shown.container)!.textContent).toMatch(/^Finishing · \d+s$/);

    shown.rerender(page(view({ ...plain, state: TurnStage.FinalAnswer, live: false })));
    expect(drawer(shown.container)).toBeNull();
    expect(shown.getByText("Just an answer.")).toBeDefined();
  });
});
