import { afterEach, beforeEach, describe, expect, test } from "bun:test";

import { App } from "@agent-harness/app/App";
import { ClientProvider } from "@agent-harness/app/client/ClientProvider";
import { QueryClientProvider, createQueryClient } from "@agent-harness/app/client/Query";
import { TurnMessages } from "@agent-harness/app/features/chat/TurnMessages";
import { entriesOfResults, SubAgentGroup } from "@agent-harness/app/features/chat/SubAgentRows";
import { GroupKind } from "@agent-harness/app/features/subagents/Rows";
import { emptyLiveTurn } from "@agent-harness/app/feed/Reducer";
import { viewOfLive } from "@agent-harness/app/feed/TurnView";
import { ContextMeter } from "@agent-harness/app/features/chat/ContextMeter";
import type { Connection } from "@agent-harness/app/connection/Connect";
import { createDemoBackend } from "@agent-harness/app/demo/Backend";
import { setNative } from "@agent-harness/app/native/Native";

import { cleanup, fireEvent, render, waitFor, waitUntilGone, within } from "./Dom";


const demoConnection = (): Connection => {
  const demo = createDemoBackend({ validate: true });
  return { mode: "demo", client: demo.client, label: "Demo data (in memory)", dispose: () => demo.client.close() };
};

const open = (hash: string, connection = demoConnection()) => {
  window.location.hash = hash;
  return { view: render(<App connection={connection} />), connection, client: connection.client };
};

export function chatTests(): void {
  beforeEach(() => {
    window.location.hash = "";
  });
  afterEach(() => cleanup());

  describe("empty user turn", () => {
    test.each([
      ["a turn with text draws the user bubble", "hello", 1],
      ["a pending job turn (no user text) draws none", "", 0],
    ])("%s", (_name, userText, bubbles) => {
      const ui = render(<TurnMessages view={viewOfLive(emptyLiveTurn(userText, "t1"), "t1")} />);
      expect(ui.container.querySelectorAll("[data-slot=bubble]").length).toBe(bubbles);
    });
  });

  describe("a subagent's question", () => {
    test("is a left agent bubble with the question and muted ids, never the person's bubble", () => {
      const text = '<delegate_question session="s1" job="j1">\nWhich file?\n</delegate_question>';
      const unknown = { sessions: { get: async () => ({ session: { parentSessionId: null } }), project: { get: async () => ({ project: null }) }, delegates: async () => ({ items: [] }) } };
      const ui = render(
        <ClientProvider value={{ client: unknown as never, mode: "browser", label: "stub" }}>
          <QueryClientProvider client={createQueryClient()}>
            <TurnMessages view={viewOfLive(emptyLiveTurn(text, "t1"), "t1")} sessionId="root" />
          </QueryClientProvider>
        </ClientProvider>,
      );
      expect(ui.container.querySelectorAll("[data-slot=bubble][data-align=end]").length).toBe(0);
      const bubble = ui.container.querySelector("[data-slot=agent-message] [data-slot=bubble][data-side=left]") as HTMLElement;
      expect(bubble.textContent).toContain("Which file?");
      expect(bubble.textContent).not.toContain("<delegate_question");
      expect(ui.container.querySelector("[data-slot=agent-message-meta]")!.textContent).toBe("job j1 · session s1");
      const header = ui.container.querySelector("[data-slot=agent-message] > [data-slot=agent-message-header]") as HTMLElement;
      expect(header.querySelector("svg")).not.toBeNull();
      expect(header.textContent).toBe("Question from Agent");
      expect(header.querySelector("[data-slot=agent-message-chevron]")).not.toBeNull();
      expect(header.nextElementSibling).toBe(bubble);
    });
  });

  describe("a subagent's block names its sender", () => {
    const delegate = { id: "s1", agentRef: "explorer", agentState: "working", agentStateCause: null, title: "Find the file", task: "Find the file", parentSessionId: "root" };
    const stub = {
      sessions: {
        get: async () => ({ session: { parentSessionId: null } }),
        project: { get: async () => ({ project: null }) },
        delegates: async () => ({ items: [delegate] }),
      },
    };
    test.each([
      ["delegate_question", "Which file?", "Question from Explorer"],
      ["delegate_result", "It is a.ts", "Explorer result"],
    ])("a %s block shows the avatar and the name of its session's agent", async (tag, body, label) => {
      const view = viewOfLive(emptyLiveTurn(`<${tag} session="s1">\n${body}\n</${tag}>`, "t1"), "t1");
      const ui = render(
        <ClientProvider value={{ client: stub as never, mode: "browser", label: "stub" }}>
          <QueryClientProvider client={createQueryClient()}>
            <TurnMessages view={view} sessionId="root" />
          </QueryClientProvider>
        </ClientProvider>,
      );
      await waitFor(() => expect(ui.container.querySelector("[data-slot=agent-message-header] [data-slot=subagent-avatar]")).not.toBeNull());
      expect(ui.container.querySelector("[data-slot=agent-message-header]")!.textContent).toContain(label);
      if (tag === "delegate_question") {
        expect(ui.container.querySelector("[data-slot=subagent-mark]")).toBeNull();
        expect(ui.container.querySelector("[data-slot=agent-message] [data-slot=bubble]")?.textContent).toContain(body);
      }
    });
  });

  describe("a delegate's result", () => {
    const reported = (root: HTMLElement) => root.querySelector("[data-slot=subagent-row][data-merged]") as HTMLElement | null;

    test("a report keeps its message and outcome while the sender is working again", async () => {
      let transcriptReads = 0;
      const stub = { sessions: {
        get: async () => ({ session: { parentSessionId: null } }),
        project: { get: async () => ({ project: null }) },
        subagents: async () => ({ items: [{ id: "s1", agentRef: "builder", agentState: "working", agentStateCause: null }] }),
        transcript: async () => { transcriptReads += 1; return { items: [] }; },
      } };
      const entries = entriesOfResults([{ job_id: "j1", call_id: null, status: "done", session_id: "s1", issue: null, summary: "First result", text: "**First result**" }]);
      const ui = render(
        <ClientProvider value={{ client: stub as never, mode: "browser", label: "stub" }}>
          <QueryClientProvider client={createQueryClient()}>
            <SubAgentGroup kind={GroupKind.Reported} entries={entries} sessionId="root" />
          </QueryClientProvider>
        </ClientProvider>,
      );
      await waitFor(() => ui.getByRole("button", { name: "Message from Builder" }));
      const row = reported(ui.container)!;
      expect(row.getAttribute("data-state")).toBe("done");
      expect(row.querySelector("strong")?.textContent).toBe("First result");
      expect(transcriptReads).toBe(0);
    });

    test("is a subagent row with its tool-style trigger (Message from ...) and Open subagent chat, its output alone in a left agent bubble (never the person's), and has no Edit nor Regenerate", async () => {
      const connection = demoConnection();
      const { session } = await connection.client.sessions.create({ title: "Lead" });
      await connection.client.turns.start({ sessionId: session.id, message: "delegate and report" });
      await waitFor(async () => expect((await connection.client.sessions.transcript({ sessionId: session.id })).items).toHaveLength(2), { timeout: 5000 });
      const ui = open(`#/sessions/${session.id}`, connection);
      await waitFor(() => expect(reported(ui.view.container)).not.toBeNull(), { timeout: 8000 });
      const row = reported(ui.view.container)!;
      await waitFor(() => expect(row.getAttribute("data-state")).toBe("done"), { timeout: 8000 });
      expect(within(row).getByRole("button", { name: "Open subagent chat" })).toBeTruthy();
      expect(row.closest("[data-slot=subagent-group]")).toBeNull();
      const pill = within(row).getByRole("button", { name: /^Message from / });
      expect(pill.textContent).toContain("Message from ");
      expect(pill.querySelector("[data-slot=trace-line]")).not.toBeNull();
      expect(pill.querySelector("[data-slot=trace-line]")?.getAttribute("data-status")).toBeNull();
      expect(pill.querySelector("[data-slot=trace-line]")?.getAttribute("data-phase")).toBe("message");
      const reportLine = pill.querySelector("[data-slot=trace-line]")!;
      expect(reportLine.querySelector("[data-slot=trace-title]")?.nextElementSibling?.querySelector("svg")).not.toBeNull();
      expect(pill.lastElementChild).toBe(reportLine);
      expect(pill.getAttribute("data-slot")).toBe("subagent-report-trigger");
      expect(row.textContent).not.toContain("1 subagent reported");
      expect(row.textContent).not.toContain("has reported");
      expect(pill.getAttribute("aria-expanded")).toBe("true");
      await waitFor(() => expect(row.querySelector("[data-slot=agent-message] [data-slot=bubble][data-side=left]")).not.toBeNull(), { timeout: 5000 });
      expect(within(row).queryByRole("button", { name: "Input" })).toBeNull();
      expect(within(row).queryByRole("button", { name: "Output" })).toBeNull();
      expect(within(row).queryByRole("button", { name: "Error" })).toBeNull();
      expect(row.querySelector("[data-slot=agent-message-header]")).toBeNull();
      expect(row.querySelectorAll("[data-slot=agent-message]").length).toBe(1);
      fireEvent.click(pill);
      expect(pill.getAttribute("aria-expanded")).toBe("false");
      expect(row.querySelector("[data-slot=agent-message]")).toBeNull();
      fireEvent.click(pill);
      expect(pill.getAttribute("aria-expanded")).toBe("true");
      const turn = row.closest("article")!;
      expect(turn.querySelectorAll("[data-slot=bubble][data-align=end]").length).toBe(0);
      expect(within(turn).queryByRole("button", { name: "Edit" })).toBeNull();
      expect(within(turn).queryByRole("button", { name: "Regenerate" })).toBeNull();
    }, 20000);

    test("shows up live in a chat that is already open: a turn the engine starts needs no reload", async () => {
      const connection = demoConnection();
      const { session } = await connection.client.sessions.create({ title: "Lead" });
      const ui = open(`#/sessions/${session.id}`, connection);
      await waitFor(() => ui.view.getByRole("group", { name: "Suggestions" }), { timeout: 5000 });
      await connection.client.turns.start({ sessionId: session.id, message: "delegate and report" });
      await waitFor(() => expect(reported(ui.view.container)).not.toBeNull(), { timeout: 8000 });
    }, 20000);
  });

  describe("a subagent row's header", () => {
    test("a working subagent reads Starting <Agent>: the chevron right after the label, then the edge icon on the same line", async () => {
      const connection = demoConnection();
      const { session } = await connection.client.sessions.create({ title: "Lead" });
      await connection.client.turns.start({ sessionId: session.id, message: "delegate a crew and hold" });
      const ui = open(`#/sessions/${session.id}`, connection);
      const group = await waitFor(() => {
        const found = ui.view.container.querySelector("[data-slot=subagent-group][data-kind=kicked_off]") as HTMLElement | null;
        expect(found?.textContent).toContain("Started 3 subagents");
        return found!;
      }, { timeout: 8000 });
      fireEvent.click(within(group).getByText(/Started 3 subagents/));
      const groupRow = await waitFor(() => ui.view.container.querySelector("[data-slot=subagent-group][data-kind=kicked_off]") as HTMLElement, { timeout: 8000 });
      const rows = await waitFor(() => {
        const found = groupRow.querySelectorAll("[data-slot=subagent-row]");
        expect(found.length).toBe(3);
        return [...found] as HTMLElement[];
      }, { timeout: 8000 });
      const row = rows.find((one) => one.getAttribute("data-state") === "working") ?? rows[0]!;
      expect(row.getAttribute("data-state")).toBe("working");
      const trigger = row.querySelector("button[aria-expanded]") as HTMLButtonElement;
      expect(trigger.getAttribute("aria-expanded")).toBe("false");
      const title = trigger.querySelector("[data-slot=trace-title]")!;
      expect(title.textContent).toBe("Starting General purpose");
      expect(title.nextElementSibling?.getAttribute("data-slot")).toBe("trace-icon");
      expect(title.nextElementSibling?.querySelector("svg")).not.toBeNull();
      const line = trigger.querySelector("[data-slot=trace-line]")!;
      expect(line.getAttribute("data-phase")).toBe("starting");
      expect(line.getAttribute("data-status")).toBe("running");
      expect(line.lastElementChild?.getAttribute("data-slot")).toBe("trace-icon");
      expect(within(row).queryByRole("button", { name: "Expand subagent" })).toBeNull();
      expect(within(row).getAllByRole("button").filter((button) => button.getAttribute("aria-expanded") !== null)).toHaveLength(1);
      const openChat = within(row).getByRole("button", { name: "Open subagent chat" });
      expect(openChat.tagName).toBe("BUTTON");
      expect(openChat.getAttribute("data-slot")).toBe("subagent-open-chat");
      expect(trigger.contains(openChat)).toBe(false);
      fireEvent.click(openChat);
      expect(trigger.getAttribute("aria-expanded")).toBe("false");
      fireEvent.click(trigger);
      expect(trigger.getAttribute("aria-expanded")).toBe("true");
      await waitFor(() => expect(row.querySelector("[data-slot=subagent-current-tool]")).not.toBeNull(), { timeout: 8000 });
      fireEvent.click(trigger);
      expect(trigger.getAttribute("aria-expanded")).toBe("false");
    }, 30000);

    test("a finished subagent reads Started <Agent>", async () => {
      const connection = demoConnection();
      const { session } = await connection.client.sessions.create({ title: "Lead" });
      await connection.client.turns.start({ sessionId: session.id, message: "delegate it" });
      const ui = open(`#/sessions/${session.id}`, connection);
      const row = await waitFor(() => { const found = ui.view.container.querySelector("[data-slot=subagent-row][data-state=done]") as HTMLElement | null; expect(found).not.toBeNull(); return found!; }, { timeout: 8000 });
      expect(row.querySelector("[data-slot=trace-title]")!.textContent).toBe("Started Researcher");
      expect(within(row).queryByRole("button", { name: "Expand subagent" })).toBeNull();
      expect(within(row).getByRole("button", { name: /Started Researcher/ })).toBeTruthy();
      const startedLine = row.querySelector("[data-slot=trace-line]")!;
      expect(startedLine.getAttribute("data-phase")).toBe("started");
      expect(within(row).getByRole("button", { name: "Open subagent chat" })).toBeTruthy();
    }, 30000);
  });

  describe("a delegate's question that opens a turn", () => {
    const delegates = async () => ({ items: [{ id: "s1", agentRef: "explorer", agentState: "blocked", agentStateCause: null, title: "Find the file", task: "Find the file", parentSessionId: "root" }] });
    const stub = {
      sessions: {
        get: async () => ({ session: { parentSessionId: null }, turns: [] }),
        project: { get: async () => ({ project: null }) },
        delegates,
      },
    };

    test("is the row Question from <Agent>: the chevron right after the label and the question in its bubble, open at first", async () => {
      const view = viewOfLive(emptyLiveTurn('<delegate_question session="s1">\nWhich file?\n</delegate_question>', "t1"), "t1");
      const ui = render(
        <ClientProvider value={{ client: stub as never, mode: "browser", label: "stub" }}>
          <QueryClientProvider client={createQueryClient()}>
            <TurnMessages view={view} sessionId="root" />
          </QueryClientProvider>
        </ClientProvider>,
      );
      const header = await waitFor(() => ui.container.querySelector("[data-slot=agent-message-header]") as HTMLElement | null);
      await waitFor(() => expect(header!.querySelector("[data-slot=subagent-avatar]")).not.toBeNull());
      const agent = ui.container.querySelector("[data-slot=agent-message][data-kind=delegate_question]") as HTMLElement;
      expect(agent).not.toBeNull();
      const label = within(header!).getByText("Question from Explorer");
      expect(label.nextElementSibling?.getAttribute("data-slot")).toBe("agent-message-chevron");
      expect(header!.getAttribute("aria-expanded")).toBe("true");
      expect(agent.querySelector("[data-slot=bubble][data-side=left]")!.textContent).toContain("Which file?");
      expect(agent.getAttribute("data-phase")).toBe("question");
      fireEvent.click(header!);
      expect(header!.getAttribute("aria-expanded")).toBe("false");
      expect(agent.querySelector("[data-slot=bubble]")).toBeNull();
    });

    test("a question inside a result-started turn is still the named bubble, headed Question from <Agent>", async () => {
      const view = viewOfLive(emptyLiveTurn('<delegate_question session="s1">\nWhich file?\n</delegate_question>', "t1"), "t1");
      const ui = render(
        <ClientProvider value={{ client: stub as never, mode: "browser", label: "stub" }}>
          <QueryClientProvider client={createQueryClient()}>
            <TurnMessages view={{ ...view, trigger: "job_result" }} sessionId="root" />
          </QueryClientProvider>
        </ClientProvider>,
      );
      await waitFor(() => expect(ui.container.querySelector("[data-slot=agent-message-header] [data-slot=subagent-avatar]")).not.toBeNull(), { timeout: 4000 });
      const heading = ui.container.querySelector("[data-slot=agent-message-header]")!.cloneNode(true) as HTMLElement;
      heading.querySelector("[data-slot=subagent-avatar]")!.remove();
      expect(heading.textContent).toBe("Question from Explorer");
    });
  });
  describe("a lead that delegates", () => {
    test("one subagent is its own row, with no Started 1 subagent folder", async () => {
      const connection = demoConnection();
      const { session } = await connection.client.sessions.create({ title: "Lead" });
      await connection.client.turns.start({ sessionId: session.id, message: "delegate" });
      const ui = open(`#/sessions/${session.id}`, connection);
      await waitFor(() => expect(ui.view.container.querySelectorAll("[data-slot=subagent-row]").length).toBe(1), { timeout: 8000 });
      expect(ui.view.container.querySelector("[data-slot=subagent-group]")).toBeNull();
      expect(ui.view.container.textContent).not.toContain("Started 1 subagent");
    }, 30000);

    test("shows one group row with live counts; a running child opens on its tool and summary, and Open is apart from expand", async () => {
      const connection = demoConnection();
      const { session } = await connection.client.sessions.create({ title: "Lead" });
      await connection.client.turns.start({ sessionId: session.id, message: "delegate a crew and hold" });
      const ui = open(`#/sessions/${session.id}`, connection);
      const group = await waitFor(() => {
        const found = ui.view.container.querySelector("[data-slot=subagent-group][data-kind=kicked_off]") as HTMLElement | null;
        expect(found?.textContent).toContain("Started 3 subagents · 3 working");
        return found!;
      }, { timeout: 8000 });
      expect(ui.view.container.querySelectorAll("[data-slot=subagent-group]").length).toBe(1);
      fireEvent.click(within(group).getByText(/Started 3 subagents/));
      const rows = await waitFor(() => {
        const found = group.querySelectorAll("[data-slot=subagent-row]");
        expect(found.length).toBe(3);
        return [...found] as HTMLElement[];
      });
      expect(rows.every((row) => row.getAttribute("data-state") === "working")).toBe(true);
      fireEvent.click(within(rows[0]!).getByRole("button", { name: /Starting General purpose/ }));
      await waitFor(() => expect(rows[0]!.querySelector("[data-slot=subagent-current-tool]")?.textContent).toBe("Bash"), { timeout: 8000 });
      expect(rows[0]!.querySelector("[data-slot=subagent-detail]")?.textContent).toMatch(/^General purpose · .*47\.1k tokens$/);
    }, 30000);
  });

  describe("chat patterns", () => {
    test("a transcript that fails to load says so with a Retry, and Retry loads it", async () => {
      const connection = demoConnection();
      const { session } = await connection.client.sessions.create({});
      const transcript = connection.client.sessions.transcript.bind(connection.client.sessions);
      let failing = true;
      (connection.client.sessions as { transcript: typeof transcript }).transcript = async (params) => {
        if (failing) {
          throw new Error("the transcript is unreadable");
        }
        return transcript(params);
      };
      const ui = open(`#/sessions/${session.id}`, connection);
      const alert = await waitFor(() => ui.view.getByText(/the transcript is unreadable/).closest<HTMLElement>("[role=alert]")!, { timeout: 8000 });
      expect(alert).not.toBeNull();
      expect(ui.view.queryByRole("group", { name: "Suggestions" })).toBeNull();
      failing = false;
      fireEvent.click(within(alert).getByRole("button", { name: "Retry" }));
      await waitFor(() => ui.view.getByRole("group", { name: "Suggestions" }), { timeout: 5000 });
    }, 20000);

    test("an empty session offers suggestions, and a click sends one", async () => {
      const connection = demoConnection();
      const { session } = await connection.client.sessions.create({});
      const ui = open(`#/sessions/${session.id}`, connection);
      const group = await waitFor(() => ui.view.getByRole("group", { name: "Suggestions" }));
      fireEvent.click(within(group).getByRole("button", { name: "What can you help me with?" }));
      await waitFor(() => ui.view.getByText("You said: What can you help me with?"), { timeout: 3000 });
      expect(ui.view.queryByRole("group", { name: "Suggestions" })).toBeNull();
    });

    test("the options of a turn show its tokens, cost and share of the model's window", async () => {
      const connection = demoConnection();
      const { session } = await connection.client.sessions.create({ labels: { model: "demo:fast" } });
      const ui = open(`#/sessions/${session.id}`, connection);
      await waitFor(() => ui.view.getByRole("group", { name: "Suggestions" }));
      fireEvent.change(ui.view.getByLabelText("Message"), { target: { value: "hello" } });
      fireEvent.click(ui.view.getByLabelText("Send"));
      const options = await waitFor(() => ui.view.getAllByRole("button", { name: "Message options" }), { timeout: 3000 });
      fireEvent.click(options[1]!);
      await waitFor(() => ui.view.getByText("0% of 200000"));
      expect(ui.view.getByText("160")).toBeTruthy();
      fireEvent.click(await waitFor(() => ui.view.getByRole("button", { name: "Model calls (1)" })));
      const calls = await waitFor(() => ui.view.getByRole("list", { name: "Model calls" }));
      expect(within(calls).getAllByRole("listitem")).toHaveLength(1);
      for (const figure of ["120 context", "120 in", "40 out"]) expect(within(calls).getByText(figure)).toBeTruthy();
      expect(calls.textContent).toContain("$0.0004");
    });

    test("a session with no stored request says what its meter could not see, never a zero for it", async () => {
      const connection = demoConnection();
      const { session } = await connection.client.sessions.create({ labels: { model: "demo:fast" } });
      const ui = open(`#/sessions/${session.id}`, connection);
      const meter = await waitFor(() => ui.view.getByRole("button", { name: "Context window: 0% used, ~0 of 200k tokens" }));
      fireEvent.pointerEnter(meter);
      fireEvent.mouseEnter(meter);
      fireEvent.focus(meter);
      await waitFor(() => ui.view.getByText("~0/200k (0%)"));
      expect(ui.view.queryByRole("list", { name: "Context by kind" })).toBeNull();
      fireEvent.click(meter);
      const rows = within(await waitFor(() => ui.view.getByRole("list", { name: "Context by kind" }))).getAllByRole("listitem");
      await waitUntilGone(() => document.querySelector("[data-slot=context-preview]"));
      expect(within(rows[0]!).getByText("not recorded")).toBeTruthy();
      expect(ui.view.getByText("Not recorded for this session", { exact: false })).toBeTruthy();
    });

    test.each([
      [475_000, true, "83k/475k (17%)", true],
      [475_000, false, "~83k/475k (17%)", true],
      [null, true, "83k tokens · window unknown", false],
    ])("the context hover preview uses window %s and reported=%s", async (window, reported, summary, hasProgress) => {
      const demo = createDemoBackend({ validate: true });
      const measure = { source: "last_request", totalTokens: 83_000, reported, estimatedTokens: 83_000, outputTokens: null, inputCostUsd: null, outputCostUsd: null, components: [], notRecorded: [] };
      (demo.client.sessions.context as { measure: unknown }).measure = async () => measure;
      const view = render(<ClientProvider value={{ client: demo.client, mode: "demo", label: "t" }}><QueryClientProvider client={createQueryClient()}><ContextMeter sessionId="s1" timelineId={null} window={window} /></QueryClientProvider></ClientProvider>);
      const trigger = await waitFor(() => view.getByRole("button", { name: /^Context window:/ }));
      fireEvent.focus(trigger);
      const preview = (await waitFor(() => view.getByText(summary))).closest<HTMLElement>("[data-slot=context-preview]")!;
      expect(within(preview).queryByRole("progressbar") !== null).toBe(hasProgress);
    });

    test("the meter prefers the window the running harness reported for the selected model route: 80k of 200k is 40%", async () => {
      const demo = createDemoBackend({ validate: true });
      const measure = { source: "last_request", totalTokens: 80_000, reported: true, estimatedTokens: 80_000, outputTokens: null, inputCostUsd: null, outputCostUsd: null, windowTokens: 200_000, route: "demo:slow", harnessSessionId: "thread-1", components: [], notRecorded: [] };
      (demo.client.sessions.context as { measure: unknown }).measure = async () => measure;
      const renderOne = (route: string) => render(<ClientProvider value={{ client: demo.client, mode: "demo", label: "t" }}><QueryClientProvider client={createQueryClient()}><ContextMeter sessionId="s1" timelineId={null} window={461_000} route={route} /></QueryClientProvider></ClientProvider>);
      const chosen = renderOne("demo:slow");
      await waitFor(() => chosen.getByRole("button", { name: "Context window: 40% used, 80k of 200k tokens" }));
      chosen.unmount();
      const other = renderOne("demo:fast");
      await waitFor(() => other.getByRole("button", { name: "Context window: 17% used, 80k of 461k tokens" }));
    });

    test("native context shows the executing model and effort without an estimated transcript split", async () => {
      const demo = createDemoBackend({ validate: true });
      (demo.client.sessions.context as { measure: unknown }).measure = async () => ({
        source: "last_request", runtime: { status: "reported", reasoning: "high" }, model: "actual",
        totalTokens: 50_000, reported: true, windowTokens: 200_000, harnessSessionId: "thread",
        components: [], notRecorded: [],
      });
      const view = render(
        <ClientProvider value={{ client: demo.client, mode: "demo", label: "t" }}>
          <QueryClientProvider client={createQueryClient()}>
            <ContextMeter sessionId="s1" timelineId={null} window={922_000} />
          </QueryClientProvider>
        </ClientProvider>,
      );
      fireEvent.click(await waitFor(() => view.getByRole("button", { name: "Context window: 25% used, 50k of 200k tokens" })));
      await waitFor(() => view.getByText("actual \u00b7 high"));
      expect(view.queryByText("Sort by size")).toBeNull();
    });

    test("a harness model limit is shown in full, without reducing current occupancy", async () => {
      const demo = createDemoBackend({ validate: true });
      const measure = { source: "last_request", totalTokens: 900_000, reported: true, estimatedTokens: 900_000, outputTokens: null, inputCostUsd: null, outputCostUsd: null, components: [], notRecorded: [] };
      (demo.client.sessions.context as { measure: unknown }).measure = async () => measure;
      const view = render(
        <ClientProvider value={{ client: demo.client, mode: "demo", label: "t" }}>
          <QueryClientProvider client={createQueryClient()}>
            <ContextMeter sessionId="s1" timelineId={null} window={1_000_000} route="claude_code:sonnet" />
          </QueryClientProvider>
        </ClientProvider>,
      );
      await waitFor(() => view.getByRole("button", { name: "Context window: 90% used, 900k of 1M tokens" }));
    });

    test.each([
      ["under 80 percent", 62_000, "Context window: 62% used, 62k of 100k tokens", false],
      ["over 80 percent", 95_000, "Context window: 95% used, 95k of 100k tokens", true],
    ])("the context ring shows a clean usage arc with the exact numbers in its label, %s", async (_name, tokens, label, warm) => {
      const demo = createDemoBackend({ validate: true });
      const measure = { source: "last_request", totalTokens: tokens, reported: true, estimatedTokens: tokens, outputTokens: null, inputCostUsd: null, outputCostUsd: null, compactionTrigger: 80_000, components: [], notRecorded: [] };
      (demo.client.sessions.context as { measure: unknown }).measure = async () => measure;
      const view = render(
        <ClientProvider value={{ client: demo.client, mode: "demo", label: "t" }}>
          <QueryClientProvider client={createQueryClient()}>
            <ContextMeter sessionId="s1" timelineId={null} window={100_000} />
          </QueryClientProvider>
        </ClientProvider>,
      );
      const trigger = await waitFor(() => view.getByRole("button", { name: label }));
      expect(trigger.textContent).toBe("");
      expect(trigger.querySelector("svg[data-slot=context-ring] [data-slot=context-ring-trigger]")).toBeNull();
      const arc = trigger.querySelector("svg[data-slot=context-ring] [data-slot=context-ring-arc]") as SVGElement;
      expect(arc.getAttribute("style")).toContain(warm ? "color-mix" : "var(--primary)");
    });

    test("the composer's meter shows the context in use against the model's window, refreshed after a turn, with the share of each kind", async () => {
      const connection = demoConnection();
      const { session } = await connection.client.sessions.create({ labels: { model: "demo:fast" } });
      const ui = open(`#/sessions/${session.id}`, connection);
      await waitFor(() => ui.view.getByRole("button", { name: "Context window: 0% used, ~0 of 200k tokens" }));
      fireEvent.change(ui.view.getByLabelText("Message"), { target: { value: "hello" } });
      fireEvent.click(ui.view.getByLabelText("Send"));
      const meter = await waitFor(() => ui.view.getByRole("button", { name: "Context window: 0% used, 120 of 200k tokens" }), { timeout: 3000 });
      fireEvent.click(meter);
      const kinds = await waitFor(() => ui.view.getByRole("list", { name: "Context by kind" }));
      expect(within(kinds).getAllByRole("listitem").filter((item) => item.hasAttribute("data-kind")).map((item) => item.getAttribute("data-kind"))).toEqual(["system", "skill", "tool_definition", "user", "assistant", "tool_call", "tool_result"]);
      const tools = within(kinds).getByRole("list", { name: "Tool definitions in detail" });
      expect(within(tools).getAllByRole("listitem").map((item) => item.getAttribute("data-part")).sort()).toEqual(["Built-in tools (3)", "docs (2)"]);
      expect(ui.view.getByText("The last request to demo:fast: the total is what the provider counted", { exact: false })).toBeTruthy();
      expect(ui.view.getByText("of 200k,", { exact: false }).textContent).toContain("$0.00024");
      expect(ui.view.getByText("Compacts at 150k tokens (75%)")).toBeTruthy();
    });

    test("an approval is a confirmation: it names the tool and the input, and Approve answers it", async () => {
      const connection = demoConnection();
      const { session } = await connection.client.sessions.create({});
      const ui = open(`#/sessions/${session.id}`, connection);
      fireEvent.change(await waitFor(() => ui.view.getByLabelText("Message")), { target: { value: "please approve this note" } });
      fireEvent.click(ui.view.getByLabelText("Send"));
      const card = await waitFor(() => ui.view.getByRole("region", { name: "Approval for write_note" }), { timeout: 3000 });
      expect(within(card).getByText("Allow write_note?")).toBeTruthy();
      expect(within(card).getByRole("button", { name: "this call" }).getAttribute("aria-pressed")).toBe("true");
      fireEvent.click(within(card).getByRole("button", { name: "this session" }));
      await waitFor(() => expect(within(card).getByRole("button", { name: "this session" }).getAttribute("aria-pressed")).toBe("true"));
      fireEvent.click(within(card).getByRole("button", { name: "Approve" }));
      await waitFor(() => ui.view.getByText("Done: the note is saved."), { timeout: 3000 });
    });

    test("a picked file becomes a chip, can be removed, and a kept one is attached when the message is sent", async () => {
      const connection = demoConnection();
      const { session } = await connection.client.sessions.create({});
      const keep = new File(["hello"], "keep.txt", { type: "text/plain" });
      const drop = new File(["x"], "drop.txt", { type: "text/plain" });
      const restore = setNative({ notify: async () => undefined, openExternal: async () => undefined, openPath: async () => false, pickFiles: async () => [keep, drop] });
      try {
        const ui = open(`#/sessions/${session.id}`, connection);
        fireEvent.click(await waitFor(() => ui.view.getByRole("button", { name: "Add" })));
        fireEvent.click(await waitFor(() => within(document.body).getByRole("menuitem", { name: "Attachments" })));
        fireEvent.click(await waitFor(() => within(document.body).getByRole("menuitem", { name: "Attach files…" })));
        const chips = await waitFor(() => ui.view.getByLabelText("Files to attach"));
        expect(within(chips).getByText("keep.txt")).toBeTruthy();
        fireEvent.click(within(chips).getByRole("button", { name: "Remove drop.txt" }));
        expect(within(chips).queryByText("drop.txt")).toBeNull();

        fireEvent.change(ui.view.getByLabelText("Message"), { target: { value: "read the file" } });
        fireEvent.click(ui.view.getByLabelText("Send"));
        await waitUntilGone(() => ui.view.queryByLabelText("Files to attach"));
        await waitFor(async () => expect((await connection.client.files.list({ sessionId: session.id })).items.map((file) => file.name)).toEqual(["keep.txt"]), { timeout: 3000 });
      } finally {
        restore();
      }
    });

    test("a file dropped on the message box becomes a chip", async () => {
      const connection = demoConnection();
      const { session } = await connection.client.sessions.create({});
      const ui = open(`#/sessions/${session.id}`, connection);
      const box = (await waitFor(() => ui.view.getByLabelText("Message"))).closest("[data-slot=input-group]")!;
      fireEvent.drop(box, { dataTransfer: { files: [new File(["a"], "dropped.md")] } });
      await waitFor(() => within(ui.view.getByLabelText("Files to attach")).getByText("dropped.md"));
    });

    test("the chat header keeps conversation controls and never contains a sidebar toggle", async () => {
      const connection = demoConnection();
      const { session } = await connection.client.sessions.create({ title: "Lead" });
      const ui = open(`#/sessions/${session.id}`, connection);
      const header = await waitFor(() => {
        const found = document.querySelector<HTMLElement>('section[aria-label="Chat panel"] > header');
        if (found === null) {
          throw new Error("the chat header is not there yet");
        }
        return found;
      });
      await waitFor(() => within(header).getByText("Lead"));
      const names = [...header.querySelectorAll("button, a[href]")].map((node) => node.getAttribute("aria-label") ?? node.textContent ?? "");
      expect(names).toEqual(["Choose a session", "Attachments", "Session settings", "New session"]);
      expect(ui.view.queryByRole("complementary", { name: "Session details" })).toBeNull();
    });

    test.each([390, 720, 800, 1024, 1280])("at %spx the workspace header owns the only sidebar toggle", async (width) => {
      const previousWidth = window.innerWidth;
      window.innerWidth = width;
      try {
        const connection = demoConnection();
        const { session } = await connection.client.sessions.create({ title: "Tablet chat" });
        const ui = open(`#/sessions/${session.id}`, connection);
        await ui.view.findByRole("textbox", { name: "Message" });
        const toggle = await ui.view.findByRole("button", { name: "Toggle sidebar" });
        expect(toggle.closest("[data-workspace-main-control]")).toBeTruthy();
        expect(ui.view.container.querySelector("[data-main-mobile-header]")).toBeNull();
        expect(ui.view.queryAllByRole("button", { name: "Toggle sidebar" })).toHaveLength(1);
      } finally {
        window.innerWidth = previousWidth;
      }
    });

    test("the branches of the session are in the settings dialog, where a branch can be made active", async () => {
      const connection = demoConnection();
      const { session } = await connection.client.sessions.create({ title: "Lead" });
      const started = await connection.client.turns.start({ sessionId: session.id, message: "first" });
      for await (const _line of connection.client.turns.follow({ sessionId: session.id, turnId: started.turn!.id })) {
        void _line;
      }
      const regenerated = await connection.client.sessions.regenerate({ sessionId: session.id, turnId: started.turn!.id });
      const original = (await connection.client.sessions.timelines({ sessionId: session.id })).items[0]!.id;
      const ui = open(`#/sessions/${session.id}`, connection);
      fireEvent.click(await waitFor(() => ui.view.getByRole("button", { name: "Session settings" })));
      const dialog = within(await waitFor(() => within(document.body).getByRole("dialog", { name: "Session settings" })));
      const branches = await waitFor(() => dialog.getByRole("region", { name: "Branches" }));
      expect(within(branches).getByText("active")).toBeTruthy();
      fireEvent.click(within(branches).getAllByRole("button", { name: "Make active" })[0]!);
      await waitFor(async () => expect((await connection.client.sessions.timelines({ sessionId: session.id })).activeTimelineId).toBe(original));
      expect(regenerated.timeline.id).not.toBe(original);
    });
  });
}
