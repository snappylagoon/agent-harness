import { afterEach, beforeEach, describe, expect, mock, spyOn, test } from "bun:test";
import { cleanup, fireEvent, releaseDom, render, waitFor, waitUntilGone, within } from "./Dom";
import { App } from "@agent-harness/app/App";
import { createDemoBackend } from "@agent-harness/app/demo/Backend";
import { HarnessId } from "@agent-harness/core/Harnesses";
import { AGENT_SESSION } from "@agent-harness/core/DelegateTalk";
import { HARNESS_NAME } from "@agent-harness/core/Identity";
import { AiQuestionAskSchema } from "@agent-harness/core/ask/index";
import { chat, type } from "./ComposerUi";
import { COUNCIL_CONFIGURE_COMMAND, PersonalityCollection, COUNCIL_SESSION_LABEL, COUNCIL_SESSION_TYPE, CouncilCollection, CouncilQuestionStatus, MemberKind, MemberStatus, RunPhase, builtInPreset } from "@agent-harness/plugin-council/Ui";
import type { CouncilBoardPreset, CouncilRun, JoinMember } from "@agent-harness/plugin-council/Ui";
import { activeCouncil } from "@agent-harness/app/features/council/Council";
import { CouncilStart } from "@agent-harness/app/features/council/CouncilRun";
import { resetFlags, setFlag } from "@agent-harness/app/features/settings/Flags";
import { CouncilSettings } from "@agent-harness/app/features/council/CouncilSettings";
import { CouncilModelPicker } from "@agent-harness/app/features/council/CouncilModelPicker";
import { AgentsTab } from "@agent-harness/app/features/settings/AgentsTab";
import { AgentBlockKind, parseAgentBlock } from "@agent-harness/app/features/chat/AgentBlocks";
import { resetLayouts, updateLayout } from "@agent-harness/app/features/layout/LayoutStore";
import { LayoutScopeKind } from "@agent-harness/app/features/layout/Constants";
import { openSessionPane } from "@agent-harness/app/features/layout/Layout";
import { resetPluginState } from "@agent-harness/app/lib/PluginState";
import { configureLoader, resetLoader } from "@agent-harness/app/modules/Loader";
import type { ModuleApi } from "@agent-harness/app/modules/ModuleEntry";
import { APP_CONTRACT, UiSlot } from "@agent-harness/app/slots/Slots";
import { DEMO_PROMPT_IDS } from "@agent-harness/app/lib/Wire";
import { ClientProvider } from "@agent-harness/app/client/ClientProvider";
import { QueryClientProvider, createQueryClient, keys } from "@agent-harness/app/client/Query";
import { TurnMessages } from "@agent-harness/app/features/chat/TurnMessages";
import { emptyLiveTurn } from "@agent-harness/app/feed/Reducer";
import { viewOfLive } from "@agent-harness/app/feed/TurnView";
import { TurnStage } from "@agent-harness/app/feed/TurnStage";
import { sessionsGridPath } from "@agent-harness/app/features/navigation/Routes";

releaseDom();
beforeEach(() => {
  window.location.hash = "";
  resetPluginState();
  resetLayouts();
});
afterEach(cleanup);

describe("Council app boundary", () => {
  test.each([
    [RunPhase.FanningOut, true], [RunPhase.Waiting, true],
    [RunPhase.HandedOver, false], [RunPhase.Failed, false], [RunPhase.Canceled, false],
  ])("%s determines active controls", (phase, active) => {
    expect(activeCouncil({ phase })).toBe(active);
  });

  test.each(['job="run-1"', "job=run-1"])("attributes Council result from %s", (attribute) => {
    const result = parseAgentBlock(`<council_result ${attribute}>\nSaved answer\n</council_result>\n(This is the answer from Council to a previous request.)`);
    expect(result).toEqual({ block: { kind: AgentBlockKind.Council, job: "run-1", session: null, ending: null, text: "Saved answer" }, rest: "" });
  });

  test("leaves malformed Council blocks as text", () => {
    const text = "<council_result job=run-1>unfinished";
    expect(parseAgentBlock(text)).toEqual({ block: null, rest: text });
  });
});

function offerCouncil(client: ReturnType<typeof createDemoBackend>["client"]) {
  const originalList = client.commands.list.bind(client.commands);
  return spyOn(client.commands, "list").mockImplementation(async (params, options) => {
    const result = await originalList(params, options);
    return { ...result, items: [...result.items, { ...result.items[0]!, id: "council", name: "council", kind: "action", plugin: "council", enabled: true, allowed: true, standing: "active" }] };
  });
}

test("the Agents editor can open an agent whose details were loaded by Council", async () => {
  const { client } = createDemoBackend({ validate: true });
  const get = spyOn(client.agents, "get");
  const agentId = "release-notes-writer";
  const queries = createQueryClient();
  const key = keys.agentDetail(agentId);
  queries.setQueryDefaults(key, { staleTime: Infinity });
  const settings = (agents: boolean) => <ClientProvider value={{ client, mode: "demo", label: "Settings fixture" }}>
    <QueryClientProvider client={queries}>
      {agents ? <AgentsTab /> : <CouncilModelPicker member={{ kind: MemberKind.Agent, agentId }} chatModel="" defaultLabel="Default model" disabled={false} onChange={() => {}} />}
    </QueryClientProvider>
  </ClientProvider>;
  try {
    const view = render(settings(false));
    await waitFor(() => expect(queries.getQueryState(key)?.status).toBe("success"));
    view.rerender(settings(true));
    fireEvent.click(await view.findByRole("button", { name: `Edit ${agentId}` }));
    const editor = within(await view.findByRole("dialog"));
    expect((editor.getByRole("textbox", { name: "Name" }) as HTMLInputElement).value).toBe(agentId);
    expect(get).toHaveBeenCalledTimes(1);
  } finally {
    cleanup();
    get.mockRestore();
    await client.close();
  }
});

test.each(["drag", "keyboard"] as const)("Council settings save member order after %s reordering", async (input) => {
  const { client } = createDemoBackend({ validate: true });
  const { items } = await client.plugins.list({});
  const plugins = spyOn(client.plugins, "list").mockResolvedValue({
    items: [{ ...items[0]!, id: "council", enabled: true, status: "mounted" }], nextCursor: null,
  });
  const create = mock(async (_preset: ReturnType<typeof builtInPreset>) => {});
  const collection = spyOn(client.pluginData, "collection").mockReturnValue({
    all: async function* () {},
    create,
  } as never);
  try {
    const ui = render(<ClientProvider value={{ client, mode: "demo", label: "Council settings" }}>
      <QueryClientProvider client={createQueryClient()}><CouncilSettings /></QueryClientProvider>
    </ClientProvider>);
    const region = await ui.findByRole("region", { name: "Council members" });
    const board = within(region);
    const handle = board.getByRole("button", { name: "Reorder Skeptic" });
    if (input === "drag") {
      const target = board.getByRole<HTMLFieldSetElement>("group", { name: "Analyst" });
      const hit = spyOn(document, "elementFromPoint").mockReturnValue(target);
      try {
        fireEvent.pointerDown(handle, { button: 0, pointerId: 1 });
        const ghost = document.querySelector('[data-slot="council-drag-ghost"]');
        expect(ghost?.getAttribute("aria-hidden")).toBe("true");
        expect(ghost?.querySelector("fieldset")?.getAttribute("aria-label")).toBe("Skeptic");
        fireEvent.pointerMove(region, { pointerId: 1 });
        expect(target.querySelector('[data-slot="council-drop-marker"]')?.getAttribute("data-side")).toBe("before");
        const last = board.getByRole("group", { name: "Pragmatist" });
        hit.mockReturnValue(last);
        fireEvent.pointerMove(region, { pointerId: 1 });
        expect(last.querySelector('[data-slot="council-drop-marker"]')?.getAttribute("data-side")).toBe("after");
        fireEvent.keyDown(handle, { key: "Escape" });
        fireEvent.pointerUp(region, { pointerId: 1 });
        expect(document.querySelector('[data-slot="council-drag-ghost"]')).toBeNull();
        expect(region.querySelector('[data-slot="council-drop-marker"]')).toBeNull();
        expect(region.querySelector("fieldset")).toBe(target);
        hit.mockReturnValue(target);
        fireEvent.pointerDown(handle, { button: 0, pointerId: 2 });
        fireEvent.pointerUp(region, { pointerId: 2 });
        expect(document.querySelector('[data-slot="council-drag-ghost"]')).toBeNull();
      } finally {
        hit.mockRestore();
      }
    } else {
      fireEvent.keyDown(handle, { key: "ArrowLeft" });
    }
    fireEvent.change(board.getByRole("textbox", { name: "Name for Skeptic" }), { target: { value: "Critic" } });
    fireEvent.click(ui.getByRole("combobox", { name: "Chair skills" }));
    fireEvent.click(await ui.findByRole("option", { name: /house-style/ }));
    fireEvent.click(ui.getByRole("button", { name: "Chair prompt" }));
    fireEvent.click(await ui.findByRole("menuitem", { name: "Choose or write prompt…" }));
    const chairPrompt = within(await ui.findByRole("dialog", { name: "System prompt · Chair" }));
    fireEvent.change(chairPrompt.getByRole("textbox", { name: "Custom system prompt" }), { target: { value: "Summarize the tradeoffs." } });
    fireEvent.click(chairPrompt.getByRole("button", { name: "Save prompt" }));
    fireEvent.click(ui.getByRole("button", { name: "Save defaults" }));
    await waitFor(() => expect(create).toHaveBeenCalledTimes(1));
    expect(create.mock.calls[0]?.[0]?.members.map((member) => member.role)).toEqual(["Critic", "Analyst", "Pragmatist"]);
    expect(create.mock.calls[0]?.[0]?.chairSkills).toEqual(["house-style"]);
    expect(create.mock.calls[0]?.[0]?.chairSystemPrompt).toBe("Summarize the tradeoffs.");
  } finally {
    collection.mockRestore();
    plugins.mockRestore();
    client.close();
  }
});

test("the composer sends its question and references with the edited Council board", async () => {
  const { client } = createDemoBackend({ validate: true });
  const list = offerCouncil(client);
  const rows: { id: string; data: CouncilBoardPreset }[] = [];
  const save = mock(async (data: CouncilBoardPreset) => { rows.push({ id: "review-preset", data }); });
  const collection = spyOn(client.pluginData, "collection").mockImplementation((_plugin, name) => ({
    all: async function* () {
      if (name === CouncilCollection.BoardPresets) yield* rows;
      if (name === PersonalityCollection.Prompts) yield { id: "researcher", version: 1, data: { name: "Researcher", text: "Distinguish facts from uncertainty." } };
    },
    create: save,
  }) as never);
  const run = spyOn(client.commands, "run").mockResolvedValue({ kind: "action", command: "council", ok: true, message: "Council running", effects: [] });
  const create = spyOn(client.sessions, "create");
  const turn = spyOn(client.turns, "start");
  try {
    const ui = await chat(false, [], { connection: { mode: "demo", client, label: "Council fixture", dispose: () => client.close() } });
    type(ui.box, "/council Review the migration");
    fireEvent.click(ui.form.getByRole("button", { name: "Send" }));
    const dialog = await ui.view.findByRole("dialog", { name: "Council" });
    expect(dialog.dataset.slot).toBe("composer-context-menu-panel");
    const panel = within(dialog);
    await panel.findByRole("region", { name: "Council members" });
    expect((ui.box as HTMLTextAreaElement).value).toBe("Review the migration");
    expect(run).not.toHaveBeenCalled();
    fireEvent.click(panel.getByRole("button", { name: "Remove Skeptic" }));
    fireEvent.click(panel.getByRole("button", { name: "Add member" }));
    const analyst = within(panel.getByRole("group", { name: "Analyst" }));
    fireEvent.click(analyst.getByRole("combobox", { name: "Choose agent" }));
    fireEvent.click(await ui.view.findByRole("option", { name: "Custom" }));
    fireEvent.click(analyst.getByRole("combobox", { name: "Skills" }));
    fireEvent.click(await ui.view.findByRole("option", { name: /house-style/ }));
    expect(analyst.queryByRole("listbox")).toBeNull();
    fireEvent.click(analyst.getByRole("button", { name: "Personality" }));
    fireEvent.click(await ui.view.findByRole("menuitem", { name: "Researcher" }));

    const chair = within(panel.getByRole("group", { name: "Chair" }));
    fireEvent.click(chair.getByRole("combobox", { name: "Choose agent" }));
    fireEvent.click(await ui.view.findByRole("option", { name: "Custom" }));
    fireEvent.click(chair.getByRole("button", { name: "System prompt" }));
    fireEvent.click(await ui.view.findByRole("menuitem", { name: "Choose or write prompt…" }));
    const editor = within(await ui.view.findByRole("dialog", { name: "System prompt · Chair" }));
    fireEvent.click(editor.getByRole("combobox", { name: "Existing prompt" }));
    fireEvent.click(await ui.view.findByRole("option", { name: new RegExp(DEMO_PROMPT_IDS.title) }));
    fireEvent.click(await editor.findByRole("button", { name: "Use prompt" }));
    const prompt = editor.getByLabelText("Custom system prompt") as HTMLTextAreaElement;
    expect(prompt.value).toContain("You name conversations");
    type(prompt, "Focus on rollback.");
    fireEvent.click(editor.getByRole("button", { name: "Save prompt" }));
    fireEvent.click(panel.getByRole("button", { name: "Presets" }));
    fireEvent.click(await ui.view.findByRole("menuitem", { name: "Save preset…" }));
    const saveModal = await ui.view.findByRole("dialog", { name: "Save Council preset" });
    const saveDialog = within(saveModal);
    type(saveDialog.getByLabelText("Preset name"), "Review setup");
    fireEvent.click(saveDialog.getByRole("button", { name: "Save preset" }));
    await waitFor(() => expect(saveModal.isConnected).toBe(false));
    expect(save).toHaveBeenCalledWith({
      name: "Review setup",
      roster: {
        members: [expect.objectContaining({ role: "Analyst", skills: ["house-style"], personality: "researcher" }), expect.objectContaining({ role: "Pragmatist" }), expect.objectContaining({ kind: "agent" })],
        chair: expect.objectContaining({ systemPrompt: "Focus on rollback." }),
      },
    }, { scopeKind: "user" });
    fireEvent.click(panel.getByRole("button", { name: "Remove Analyst" }));
    fireEvent.click(chair.getByRole("button", { name: "System prompt" }));
    fireEvent.click(await ui.view.findByRole("menuitem", { name: "Default prompt" }));
    fireEvent.click(panel.getByRole("button", { name: "Presets" }));
    fireEvent.click(await ui.view.findByRole("menuitem", { name: "Review setup" }));
    type(ui.box, 'Review "C:\\work" with $release-notes');
    expect(run).not.toHaveBeenCalled();
    fireEvent.click(ui.form.getByRole("button", { name: "Send to Council" }));
    await waitFor(() => expect(turn).toHaveBeenCalledOnce());
    const made = create.mock.calls.map(([input]) => input).find((input) => input?.labels?.[COUNCIL_SESSION_LABEL] === "true");
    const input = run.mock.calls[0]?.[0];
    const sessionId = made?.sessionId;
    expect(sessionId).toBeDefined();
    expect(sessionId).not.toBe(ui.sessionId);
    expect(input).toMatchObject({ sessionId, command: COUNCIL_CONFIGURE_COMMAND, confirmed: true });
    expect(turn.mock.calls[0]?.[0]).toMatchObject({ sessionId, message: 'Review "C:\\work" with $release-notes', references: [expect.objectContaining({ kind: "skill", id: "release-notes" })] });
    const args = input?.arguments as Record<string, string>;
    expect(JSON.parse(args.roster!)).toEqual(JSON.parse(JSON.stringify(rows[0]!.data.roster)));
  } finally { cleanup(); list.mockRestore(); collection.mockRestore(); run.mockRestore(); create.mockRestore(); turn.mockRestore(); await client.close(); }
}, 20000);

test.each(["background", "legacy", "conversation"])("a %s Council result shows replies and opens member sessions beside the chat", async (mode) => {
  const { client } = createDemoBackend({ validate: true });
  const { session } = await client.sessions.create({});
  const list = offerCouncil(client);
  const preset = builtInPreset("ask", "test:model")!;
  const members: JoinMember[] = [
    { index: 0, sessionId: "child-1", status: MemberStatus.Completed, reply: { text: "Run the rollout on staging.", childSessionId: "child-1", model: "test:review-model", totalTokens: 118_100, elapsedMs: 229_000, endedAt: "2026-12-20T13:51:00Z" } },
    { index: 1, status: MemberStatus.Completed, reply: { text: "Keep rollback ready.", totalTokens: 1200 } },
    { index: 2, status: MemberStatus.TimedOut },
  ];
  // The join record the engine writes: the chair answer is the turn's own text, not a field of the run.
  const run: CouncilRun = {
    id: "council-run", turnId: "turn-1", phase: RunPhase.HandedOver, members, minimumReplies: 2, wrapUpSeconds: 120, readOnly: false, isolation: "shared",
    focus: "Check the deployment", preset, brief: { context: "" }, startedAt: Date.parse("2026-12-20T13:47:00Z"),
  };
  // A run stored before the join record: it still renders, with the chair answer it stored.
  const oldStored = {
    id: "council-run", focus: "Check the deployment", preset, brief: { context: "" }, mode: "background",
    startedAt: Date.parse("2026-12-20T13:47:00Z"), synthesisStartedAt: Date.parse("2026-12-20T13:50:54Z"), memberSessions: { 0: "child-1" },
    state: {
      phase: "completed", answer: { text: "The chair recommends staging.", model: "test:chair-model", totalTokens: 700, elapsedMs: 6_000, endedAt: "2026-12-20T13:51:00Z" },
      members: members.map(({ index: _index, sessionId: _session, ...member }) => member),
    },
  };
  const stored = mode === "background" ? oldStored : run;
  const collection = spyOn(client.pluginData, "collection").mockReturnValue({ all: async function* () { yield { data: stored }; } } as never);
  const marker = '<council_result job="council-run">\nThe chair recommends staging.\n</council_result>';
  const inline = mode !== "background";
  const text = mode === "legacy" ? marker : "The chair recommends staging.";
  const turn = viewOfLive(emptyLiveTurn(inline ? "Check the deployment" : marker, "council-result"), "council-result");
  const inspection = {
    callId: "read-reply", toolUseId: "read-reply", name: AGENT_SESSION, input: { target: "child-1" },
    status: "succeeded" as const, output: '<agent_session session="child-1">', isError: false,
    askId: undefined, access: undefined, decidedBy: undefined, reason: undefined,
  };
  try {
    const ui = render(<ClientProvider value={{ client, mode: "demo", label: "Council fixture" }}>
      <QueryClientProvider client={createQueryClient()}>
        <TurnMessages
          view={inline ? { ...turn, state: TurnStage.FinalAnswer, live: false, endedAt: Date.parse("2026-12-20T13:51:00Z"),
            tools: mode === "conversation" ? { [inspection.callId]: inspection } : {}, parts: [
            ...(mode === "conversation" ? [
              { kind: "text" as const, text: "Checking Council evidence." },
              { kind: "tool" as const, callId: inspection.callId },
              { kind: "reasoning" as const, text: "Comparing member answers." },
            ] : []),
            { kind: "text", text },
          ] } : turn}
          sessionId={session.id}
          sessionType={mode === "legacy" ? COUNCIL_SESSION_TYPE : "chat"}
          councilRun={mode === "conversation" ? run : undefined}
        />
      </QueryClientProvider>
    </ClientProvider>);
    if (mode === "conversation") {
      const chair = ui.getByRole("button", { name: /^Starting Chair Synthesis/ });
      expect(chair.getAttribute("aria-expanded")).toBe("false");
      expect(ui.queryByRole("button", { name: "Read messages from Analyst" })).toBeNull();
      fireEvent.click(chair);
      const work = within(ui.getByRole("region", { name: "Work steps" }));
      expect(work.getByText("Checking Council evidence.")).toBeTruthy();
      expect(work.getByRole("button", { name: "Read messages from Analyst" })).toBeTruthy();
    }
    const synthesis = ui.getByText("The chair recommends staging.");
    expect(synthesis.closest('[data-slot="council-answer"]')).not.toBeNull();
    expect(synthesis.closest('[data-slot="agent-message"]')).toBeNull();
    const beside = await ui.findByRole("button", { name: "Open Council members beside the lead" });
    const message = ui.getByRole("button", { name: "Message from Council" });
    expect(message.getAttribute("aria-expanded")).toBe("false");
    expect(ui.queryByRole("region", { name: "Council member replies" })).toBeNull();
    expect(ui.queryByText(/^Chair · chair-model · 700 tokens · Ended .+ · 6s$/) !== null).toBe(mode === "background");
    expect(ui.queryByText("Council total · 120k reported tokens · 4m 0s") !== null).toBe(mode === "background");
    expect(ui.getByRole("button", { name: "View run" })).toBeTruthy();
    fireEvent.click(message);
    const replyRegion = await ui.findByRole("region", { name: "Council member replies" });
    expect(message.compareDocumentPosition(replyRegion) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(replyRegion.compareDocumentPosition(synthesis) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(ui.queryByRole("button", { name: "Member replies" })).toBeNull();
    const replies = within(replyRegion);
    expect(replies.getByText("Run the rollout on staging.")).toBeTruthy();
    expect(replies.getByText(/^Analyst · review-model · 118.1k tokens · Ended .+ · 3m 49s$/)).toBeTruthy();
    expect(replies.getByText("Keep rollback ready.")).toBeTruthy();
    expect(replies.getByText("Timed out")).toBeTruthy();
    expect(replies.getAllByRole("button", { name: /beside the lead/ })).toHaveLength(1);
    fireEvent.click(message);
    expect(message.getAttribute("aria-expanded")).toBe("false");
    await waitUntilGone(() => ui.queryByRole("region", { name: "Council member replies" }));
    expect(ui.getByText("The chair recommends staging.")).toBe(synthesis);
    fireEvent.click(beside);
    expect(window.location.hash).toBe(`#${sessionsGridPath(["child-1"])}`);
  } finally { cleanup(); list.mockRestore(); collection.mockRestore(); await client.close(); }
}, 20000);

test.each(["new", "existing"])("an installed module can open the shared panel in %s chats", async (kind) => {
  const demo = createDemoBackend({ validate: true });
  const { client } = demo;
  const sessionId = kind === "existing" ? (await client.sessions.create({})).session.id : null;
  const create = spyOn(client.sessions, "create");
  demo.setUi([{
    id: "ui-plugins/draft_helper.panel", owner: "ui-plugins",
    entry: { slot: UiSlot.ChatComposerContextMenu, order: 1, kind: "module", title: "Draft helper", entry: "module.js", requires: { contract: APP_CONTRACT } },
    module: { plugin: "draft_helper", file: "module.js", hash: "aaaaaaaaaaaaaaaa" },
  }]);
  const importer = mock(async () => ({
    default: (api: ModuleApi) => () => (
      <button type="button" onClick={() => api.composer?.setDraft(api.composer.sessionId ?? "Draft from plugin")}>Fill draft</button>
    ),
  }));
  configureLoader({ desktop: () => true, importer });
  try {
    window.location.hash = sessionId === null ? "#/sessions?new=1" : `#/sessions/${sessionId}`;
    const view = render(<App connection={{ mode: "demo", client, label: "Plugin fixture", dispose: () => client.close() }} />);
    const launcher = await view.findByRole("button", { name: "Draft helper" });
    expect(importer).not.toHaveBeenCalled();
    fireEvent.click(launcher);
    const panel = await view.findByRole("dialog", { name: "Draft helper" });
    expect(panel.dataset.slot).toBe("composer-context-menu-panel");
    fireEvent.click(await within(panel).findByRole("button", { name: "Fill draft" }));
    expect((view.getByLabelText("Message") as HTMLTextAreaElement).value).toBe(sessionId ?? "Draft from plugin");
    fireEvent.click(within(panel).getByRole("button", { name: "Close plugin panel" }));
    expect(launcher.getAttribute("aria-expanded")).toBe("false");
    expect(create).not.toHaveBeenCalled();
  } finally { cleanup(); resetLoader(); create.mockRestore(); await client.close(); }
}, 20000);

test("the first Council submission creates its chat and reuses it on retry", async () => {
  const { client } = createDemoBackend({ validate: true });
  const project = await client.projects.create({ name: "Council project" });
  const list = offerCouncil(client);
  const collection = spyOn(client.pluginData, "collection").mockReturnValue({ all: async function* () {} } as never);
  const create = spyOn(client.sessions, "create");
  const turn = spyOn(client.turns, "start");
  const file = { name: "deploy.md", path: "C:/project/deploy.md", dir: "C:/project", kind: "file", root: "project" } as const;
  const find = spyOn(client.files, "find").mockResolvedValue({ items: [file], truncated: false });
  const run = spyOn(client.commands, "run")
    .mockRejectedValueOnce(new Error("Council acknowledgement was lost"))
    .mockResolvedValue({ kind: "action", command: "council", ok: true, message: "Council running", effects: [] });
  try {
    window.location.hash = `#/projects/${project.id}/new`;
    const view = render(<App connection={{ mode: "demo", client, label: "Council fixture", dispose: () => client.close() }} />);
    const box = await waitFor(() => within(view.container.querySelector('section[aria-label="New session"]')!).getByLabelText("Message"));
    const form = within(box.closest("form")!);
    type(box, "/coun");
    fireEvent.click(await view.findByText("/council"));
    const submit = await form.findByRole("button", { name: "Send to Council" });
    expect((submit as HTMLButtonElement).disabled).toBe(true);
    type(box, "Explain the deployment @deploy");
    fireEvent.click(await view.findByText(file.name));
    expect(find).toHaveBeenCalledWith({ projectId: project.id, query: "deploy" });
    await waitFor(() => expect((submit as HTMLButtonElement).disabled).toBe(false));
    expect(create).not.toHaveBeenCalled();
    fireEvent.click(submit);
    await waitFor(() => expect(run).toHaveBeenCalledTimes(1));
    expect(turn).not.toHaveBeenCalled();
    await waitFor(() => expect((submit as HTMLButtonElement).disabled).toBe(false));
    fireEvent.click(submit);

    const sessionId = create.mock.calls[0]?.[0]?.sessionId;
    expect(sessionId).toBeDefined();
    await waitFor(() => expect(window.location.hash).toContain(`/sessions/${sessionId}`));
    expect(create.mock.calls.map(([input]) => input?.sessionId)).toEqual([sessionId, sessionId]);
    expect(run.mock.calls.map(([input]) => input?.command)).toEqual([COUNCIL_CONFIGURE_COMMAND, COUNCIL_CONFIGURE_COMMAND]);
    expect(turn).toHaveBeenCalledOnce();
    expect(turn.mock.calls[0]?.[0]).toMatchObject({ sessionId, message: `Explain the deployment @${file.path}`, references: [expect.objectContaining({ kind: "file", id: file.path })], externalRef: sessionId });
  } finally { cleanup(); list.mockRestore(); collection.mockRestore(); create.mockRestore(); turn.mockRestore(); find.mockRestore(); run.mockRestore(); await client.close(); }
}, 20000);

test("the project chat's New session menu starts a Council with the selected agents and harnesses", async () => {
  const { client } = createDemoBackend({ validate: true });
  const project = await client.projects.create({ name: "Council menu project" });
  const { session: existing } = await client.sessions.create({ project: project.id });
  const offerings = await client.models.list({});
  const offered = offerings.items[0]!;
  const speechList = spyOn(client.models, "list").mockResolvedValue({
    ...offerings,
    items: [...offerings.items,
      { ...offered, address: "local:whisper-tiny", name: "Whisper Tiny", capabilities: { input: { modalities: ["audio"] }, output: { modalities: ["text"] } } },
      { ...offered, address: "local:tts", name: "Speech generation", capabilities: { input: { modalities: ["text"] }, output: { modalities: ["audio"] } } },
    ],
  });
  const nativeModels = await client.harnesses.models({});
  const models = spyOn(client.harnesses, "models").mockResolvedValue({
    harnesses: nativeModels.harnesses.map((row) => ({
      ...row,
      models: row.models.map((model) => model.id === "sonnet"
        ? { ...model, reasoning: { supportedEfforts: ["low", "medium", "high"], defaultEffort: "low" } }
        : model),
    })),
  });
  const list = offerCouncil(client);
  const configured = builtInPreset("code-plan", offered.address)!;
  const collection = spyOn(client.pluginData, "collection").mockImplementation((_plugin, name) => ({
    all: async function* () {
      if (name === CouncilCollection.Presets) yield { id: "ask", data: { ...configured, count: 2, chairSkills: ["house-style"] } };
    },
  }) as never);
  const create = spyOn(client.sessions, "create");
  const turn = spyOn(client.turns, "start");
  const run = spyOn(client.commands, "run").mockResolvedValue({ kind: "action", command: COUNCIL_CONFIGURE_COMMAND, ok: true, message: "Council roster saved", effects: [] });
  try {
    window.location.hash = `#/sessions/${existing.id}`;
    const view = render(<App connection={{ mode: "demo", client, label: "Council fixture", dispose: () => client.close() }} />);
    fireEvent.click(await view.findByRole("button", { name: "Choose agent for new session" }));
    const menu = within(await view.findByRole("menu", { name: "Choose agent for new session" }));
    fireEvent.click(await menu.findByRole("menuitem", { name: "Council" }));
    const board = within(await view.findByRole("dialog", { name: "Council" }));
    expect(window.location.hash).toBe(`#/projects/${project.id}/new?session_type=council`);
    const members = within(await board.findByRole("region", { name: "Council members" }));
    expect(members.getAllByRole("group")).toHaveLength(2);
    const member = within(members.getByRole("group", { name: "Architecture" }));
    expect(member.getByRole("combobox", { name: "Choose agent" }).textContent).toContain("Assistant");
    const prompt = member.getByRole("button", { name: "System prompt" });
    expect(prompt.textContent).toContain("Agent prompt");
    fireEvent.click(prompt);
    fireEvent.click(await view.findByRole("menuitem", { name: "Choose or write prompt…" }));
    const editor = within(await view.findByRole("dialog", { name: "System prompt · Architecture" }));
    fireEvent.change(editor.getByRole("textbox", { name: "Custom system prompt" }), { target: { value: "Look for migration risks." } });
    fireEvent.click(editor.getByRole("button", { name: "Save prompt" }));
    fireEvent.click(member.getByRole("combobox", { name: "Skills" }));
    fireEvent.click(await view.findByRole("option", { name: /house-style/ }));
    fireEvent.click(member.getByRole("combobox", { name: "Choose agent" }));
    fireEvent.click(await view.findByRole("option", { name: "Custom" }));
    expect(member.getByRole("combobox", { name: "Skills" })).toBeTruthy();
    fireEvent.click(member.getByRole("combobox", { name: "Choose agent" }));
    fireEvent.click(await view.findByRole("option", { name: /Assistant/ }));
    expect(member.getByRole("combobox", { name: "Skills" })).toBeTruthy();
    expect(member.getByRole("button", { name: "System prompt" }).textContent).toContain("Council prompt");
    fireEvent.click(member.getByRole("button", { name: "Model" }));
    const chatModels = within(await view.findByRole("group", { name: "Models" }));
    expect(chatModels.queryByText("Whisper Tiny")).toBeNull();
    expect(chatModels.queryByText("Speech generation")).toBeNull();
    const harness = within(await view.findByRole("region", { name: "Harness" }));
    fireEvent.click(harness.getByRole("button", { name: "Claude Code" }));
    const choices = within(await view.findByRole("group", { name: "Models" }));
    fireEvent.click(choices.getByRole("button", { name: /^Sonnet.*Token limits/ }));
    fireEvent.keyDown(view.getByLabelText("Reasoning level"), { key: "ArrowRight" });
    const model = member.getByRole("button", { name: "Model" });
    expect(model.querySelector('[data-slot="fade-text"]')?.getAttribute("title")).toBe("Sonnet Medium");
    expect(model.lastElementChild?.getAttribute("aria-hidden")).toBe("true");
    fireEvent.click(choices.getByRole("button", { name: /^Haiku.*Token limits/ }));
    expect((view.getByLabelText("Reasoning level") as HTMLInputElement).disabled).toBe(true);
    fireEvent.click(choices.getByRole("button", { name: /^Sonnet.*Token limits/ }));
    fireEvent.keyDown(view.getByLabelText("Reasoning level"), { key: "ArrowRight" });
    fireEvent.click(member.getByRole("button", { name: "Model" }));
    expect(member.getByRole("button", { name: "Model" }).getAttribute("aria-expanded")).toBe("false");
    const chair = within(board.getByRole("group", { name: "Chair" }));
    expect(chair.getByRole("combobox", { name: "Choose agent" }).textContent).toContain("Assistant");
    const box = within(view.container.querySelector<HTMLElement>('section[aria-label="New session"]')!).getByLabelText("Message");
    type(box, "Review the release");
    expect(create).not.toHaveBeenCalled();
    fireEvent.click(view.getByRole("button", { name: "Send to Council" }));
    await waitFor(() => expect(turn).toHaveBeenCalledOnce());
    const sessionId = create.mock.calls[0]?.[0]?.sessionId;
    expect(create.mock.calls[0]?.[0]).toMatchObject({ sessionId, project: project.id, labels: { [COUNCIL_SESSION_LABEL]: "true" } });
    expect(run.mock.calls[0]?.[0]).toMatchObject({ sessionId, command: COUNCIL_CONFIGURE_COMMAND, confirmed: true });
    const args = run.mock.calls[0]?.[0]?.arguments as Record<string, string>;
    expect(JSON.parse(args.roster!)).toMatchObject({
      members: [expect.objectContaining({ kind: MemberKind.Agent, agentId: "assistant", harness: HarnessId.ClaudeCode, model: "sonnet", reasoning: "medium", skills: ["house-style"], systemPrompt: "Look for migration risks." }), expect.objectContaining({ role: "Implementation" })],
      chair: { kind: MemberKind.Agent, agentId: "assistant", harness: HARNESS_NAME, skills: ["house-style"] },
      minimumReplies: 2,
      synthesisInstructions: configured.instructions,
    });
    expect(turn.mock.calls[0]?.[0]).toMatchObject({ sessionId, message: "Review the release" });
    await waitFor(() => expect(window.location.hash).toContain(`/sessions/${sessionId}`));
  } finally { cleanup(); speechList.mockRestore(); models.mockRestore(); list.mockRestore(); collection.mockRestore(); create.mockRestore(); turn.mockRestore(); run.mockRestore(); await client.close(); }
}, 20000);

test("a Council member’s question follows the starting input in the transcript", async () => {
  const { client } = createDemoBackend({ validate: true });
  const list = offerCouncil(client);
  const collection = spyOn(client.pluginData, "collection").mockReturnValue({
    all: async function* ({ scopeId }: { scopeId?: string }) {
      if (scopeId === undefined) return;
      const { session } = await client.sessions.get({ sessionId: scopeId });
      const data: CouncilRun = {
        id: "council-run", focus: "Check the deployment", preset: builtInPreset("code-plan", "test:model")!, startedAt: 1, turnId: "turn-1", phase: RunPhase.Waiting, members: [{ index: 0, sessionId: "child-1", status: MemberStatus.Pending }], minimumReplies: 1, wrapUpSeconds: 120, readOnly: false, isolation: "shared",
        brief: { context: "", origin: { timelineId: session.activeTimelineId!, turnId: null } },
        questions: [{
          id: "question-one", status: CouncilQuestionStatus.Pending, text: "Which environment?",
          afterTurnId: null, askedAt: 2, memberIndex: 0, model: "test:actual-model",
          form: AiQuestionAskSchema.parse({
            id: "ask:environment", subject: { kind: "tool_call", id: "environment" }, title: "Deployment",
            questions: [{ id: "env", title: "Which environment?", options: [{ id: "staging", title: "Staging" }] }],
          }),
        }],
      };
      yield { data };
    },
  } as never);
  const run = spyOn(client.commands, "run").mockResolvedValue({ kind: "action", command: "council:reply", ok: true, message: "Reply sent to Council", effects: [] });
  try {
    const ui = await chat(false, [], { connection: { mode: "demo", client, label: "Council fixture", dispose: () => client.close() } });
    const start = await ui.view.findByText(/Members working/);
    const questionLabel = ui.view.getByRole("button", { name: /Question from Council/ });
    expect(questionLabel.querySelector('[data-slot="trace-line"]')).not.toBeNull();
    const question = within(questionLabel.closest('[data-slot="council-question"]')!).getByText("Which environment?");
    expect(start.compareDocumentPosition(question) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(ui.view.getByText(/actual-model/)).toBeTruthy();
    const composer = ui.view.getByRole("region", { name: "Question from the agent" });
    fireEvent.click(within(composer).getByRole("radio", { name: "Staging" }));
    fireEvent.click(within(composer).getByRole("button", { name: "Send answers" }));
    await waitFor(() => expect(run).toHaveBeenCalledWith({ sessionId: ui.sessionId, command: "council:reply", arguments: { run: "council-run", question: "question-one", replies: JSON.stringify([{ questionId: "env", chosen: ["staging"] }]) } }));
  } finally { cleanup(); list.mockRestore(); collection.mockRestore(); run.mockRestore(); await client.close(); }
}, 20000);

describe("Council group card", () => {
  const preset = builtInPreset("code-plan", "test:model")!;
  const joined = (over: Partial<CouncilRun> = {}, members: JoinMember[] = [
    { index: 0, sessionId: "child-1", status: MemberStatus.Completed, reply: { text: "A", changedFiles: ["src/a.ts", "src/b.ts"], warning: "Shared the workspace" } },
    { index: 1, sessionId: "child-2", status: MemberStatus.Failed, reason: "boom" },
  ]): CouncilRun => ({
    id: "run-1", turnId: "turn-1", phase: RunPhase.Waiting, members, minimumReplies: 1, wrapUpSeconds: 90, readOnly: false, isolation: "worktree",
    focus: "Check", preset, brief: { context: "" }, startedAt: 1, ...over,
  });
  const show = async (run: CouncilRun) => {
    const { client } = createDemoBackend({ validate: true });
    const { session } = await client.sessions.create({});
    const ui = render(<ClientProvider value={{ client, mode: "demo", label: "Council card" }}>
      <QueryClientProvider client={createQueryClient()}><CouncilStart run={run} sessionId={session.id} /></QueryClientProvider>
    </ClientProvider>);
    return { ui, client };
  };
  afterEach(() => resetFlags());

  test("the group header toggles the whole row and member rows show their state", async () => {
    const { ui, client } = await show(joined({ phase: RunPhase.HandedOver }));
    try {
      const rows = () => [...ui.container.querySelectorAll('[data-slot="subagent-row"]')];
      expect(rows().map((row) => row.getAttribute("data-state"))).toEqual(["done", "failed"]);
      const header = ui.getByRole("button", { name: /2 subagents reported/ });
      fireEvent.click(header);
      expect(header.getAttribute("aria-expanded")).toBe("false");
      await waitUntilGone(() => ui.container.querySelector('[data-slot="subagent-row"]'));
    } finally { cleanup(); await client.close(); }
  });

  test.each([true, false])("the open-all-beside button follows the dock flag (%s)", async (dock) => {
    setFlag("dockEnabled", dock);
    const { ui, client } = await show(joined());
    try {
      expect(ui.queryByRole("button", { name: "Open 2 subagents beside the lead" }) !== null).toBe(dock);
    } finally { cleanup(); await client.close(); }
  });

  test.each([
    [RunPhase.FanningOut, "Starting members"], [RunPhase.Waiting, "Members working"], [RunPhase.HandedOver, "Chair answering"],
    [RunPhase.Failed, "Failed"], [RunPhase.Canceled, "Canceled"],
  ])("the join summary of phase %s", async (phase, label) => {
    const { ui, client } = await show(joined({ phase }));
    try {
      expect(ui.getByRole("status").textContent).toBe(`${label} · 1/${preset.count} replies, quorum 1`);
      expect(ui.queryByRole("button", { name: "Stop Council" }) !== null).toBe(activeCouncil({ phase }));
    } finally { cleanup(); await client.close(); }
  });

  test("shared isolation warns, read only says so, and changed files are listed", async () => {
    const shared = await show(joined({ isolation: "shared", wrapUpDue: true }, [
      { index: 0, sessionId: "child-1", status: MemberStatus.Completed, reply: { text: "A", changedFiles: ["1", "2", "3", "4", "5", "6", "7"], warning: "Shared the workspace" } },
    ]));
    try {
      expect(shared.ui.getByText(/share one workspace and may overwrite/)).toBeTruthy();
      expect(shared.ui.getByText("Wrap-up after 90s · Wrap-up requested")).toBeTruthy();
      expect(shared.ui.getByText(/changed 1, 2, 3, 4, 5 and 2 more/)).toBeTruthy();
      expect(shared.ui.getByText("Shared the workspace")).toBeTruthy();
    } finally { cleanup(); await shared.client.close(); }
    const readOnly = await show(joined({ readOnly: true, isolation: "shared" }));
    try {
      expect(readOnly.ui.getByText("Read only")).toBeTruthy();
      expect(readOnly.ui.queryByText(/overwrite each other/)).toBeNull();
    } finally { cleanup(); await readOnly.client.close(); }
  });

  test("an old stored run with a legacy mode and answer still renders", async () => {
    const old = { ...joined({ phase: RunPhase.HandedOver }), mode: "background", answer: { text: "Old answer" } } as CouncilRun;
    const { ui, client } = await show(old);
    try {
      expect(ui.getByRole("button", { name: "View run" })).toBeTruthy();
      expect(ui.getByRole("status").textContent).toContain("Chair answering");
    } finally { cleanup(); await client.close(); }
  });
});

test.each([["dock", true], ["tab list", false]] as const)("%s: a tab switch keeps the Council panel and its unsaved member edits", async (_name, dock) => {
  const { client } = createDemoBackend({ validate: true });
  const list = offerCouncil(client);
  const collection = spyOn(client.pluginData, "collection").mockImplementation(() => ({ all: async function* () {} }) as never);
  try {
    setFlag("dockEnabled", dock);
    const ui = await chat(false, [], { connection: { mode: "demo", client, label: "Council fixture", dispose: () => client.close() } });
    const other = (await client.sessions.create({ title: "Beta" })).session.id;
    const openTab = async (sessionId: string) => {
      updateLayout({ kind: LayoutScopeKind.Global, id: "", sessionId: ui.sessionId }, (doc) => openSessionPane(doc, sessionId, { mode: "open-or-activate" }));
      await waitFor(() => expect(document.querySelector(`[data-pane-session="${sessionId}"] textarea`)).not.toBeNull());
    };
    type(ui.box, "/council Review");
    fireEvent.click(ui.form.getByRole("button", { name: "Send" }));
    const council = () => within(document.body).queryByRole("dialog", { name: "Council" });
    await waitFor(() => expect(council()).not.toBeNull());
    fireEvent.click(await within(council()!).findByRole("button", { name: "Remove Analyst" }));
    await openTab(other);
    await waitUntilGone(council);
    await openTab(ui.sessionId);
    await waitFor(() => expect(council() === null).toBe(false));
    expect(within(council()!).queryByRole("button", { name: "Remove Analyst" }) === null).toBe(true);
  } finally { cleanup(); resetFlags(); resetLayouts(); list.mockRestore(); collection.mockRestore(); await client.close(); }
}, 30000);
