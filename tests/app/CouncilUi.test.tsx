import { afterEach, beforeEach, describe, expect, spyOn, test } from "bun:test";
import { cleanup, fireEvent, releaseDom, render, waitFor, within } from "./Dom";
import { App } from "@agent-harness/app/App";
import { createDemoBackend } from "@agent-harness/app/demo/Backend";
import { chat, type } from "./ComposerUi";
import { CouncilQuestionStatus, MemberStatus, RunPhase, builtInPreset } from "@agent-harness/plugin-council/Ui";
import type { CouncilRun, RunState } from "@agent-harness/plugin-council/Ui";
import { activeCouncil, councilArguments } from "@agent-harness/app/features/council/Council";
import { AgentBlockKind, parseAgentBlock } from "@agent-harness/app/features/chat/AgentBlocks";
import { resetLayouts } from "@agent-harness/app/features/layout/LayoutStore";
import { resetPluginState } from "@agent-harness/app/lib/PluginState";

releaseDom();
beforeEach(() => {
  window.location.hash = "";
  resetPluginState();
  resetLayouts();
});
afterEach(cleanup);

describe("Council app boundary", () => {
  test.each([
    [RunPhase.Queued, true], [RunPhase.Deliberating, true], [RunPhase.Synthesizing, true],
    [RunPhase.Completed, false], [RunPhase.Failed, false], [RunPhase.Canceled, false],
  ])("%s determines active controls", (phase, active) => {
    expect(activeCouncil({ phase } as RunState)).toBe(active);
  });

  test.each(['job="run-1"', "job=run-1"])("attributes Council result from %s", (attribute) => {
    const result = parseAgentBlock(`<council_result ${attribute}>\nSaved answer\n</council_result>\n(This is the answer from Council to a previous request.)`);
    expect(result).toEqual({ block: { kind: AgentBlockKind.Council, job: "run-1", session: null, ending: null, text: "Saved answer" }, rest: "" });
  });

  test("keeps focus prose inside one named argument", () => {
    expect(councilArguments('Review "C:\\work"\nthen discuss members=8', "ask", 2, "")).toBe('preset="ask" members=2 focus="Review \\"C:\\\\work\\"\nthen discuss members=8"');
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

test("the composer sends Council only when setup is confirmed", async () => {
  const { client } = createDemoBackend({ validate: true });
  const list = offerCouncil(client);
  const collection = spyOn(client.pluginData, "collection").mockReturnValue({
    all: async function* () {}, list: async () => ({ items: [], nextCursor: null }),
  } as never);
  const run = spyOn(client.commands, "run").mockResolvedValue({ kind: "action", ok: true, message: "Council running", effects: [] });
  try {
    const ui = await chat(false, [], { connection: { mode: "demo", client, label: "Council fixture", dispose: () => client.close() } });
    type(ui.box, "/council Review the migration");
    fireEvent.click(ui.form.getByRole("button", { name: "Send" }));
    const count = await waitFor(() => ui.form.getByLabelText("Council members") as HTMLSelectElement);
    await waitFor(() => expect(count.disabled).toBe(false));
    expect(run).not.toHaveBeenCalled();
    const context = ui.form.getByLabelText("Council context") as HTMLTextAreaElement;
    expect(context.value).toBe("");
    fireEvent.change(count, { target: { value: "2" } });
    fireEvent.change(context, { target: { value: "Only the rollback plan" } });
    expect(run).not.toHaveBeenCalled();
    fireEvent.click(ui.form.getByRole("button", { name: "Send to Council" }));
    await waitFor(() => expect(run).toHaveBeenCalledWith({ sessionId: ui.sessionId, command: "council:run", arguments: 'preset="ask" members=2 focus="Review the migration" context="Only the rollback plan"', confirmed: true }));
  } finally { cleanup(); list.mockRestore(); collection.mockRestore(); run.mockRestore(); await client.close(); }
}, 20000);

test("the first Council submission creates its chat and reuses it on retry", async () => {
  const { client } = createDemoBackend({ validate: true });
  const list = offerCouncil(client);
  const collection = spyOn(client.pluginData, "collection").mockReturnValue({ all: async function* () {} } as never);
  const create = spyOn(client.sessions, "create");
  const turn = spyOn(client.turns, "start");
  const run = spyOn(client.commands, "run")
    .mockRejectedValueOnce(new Error("Council acknowledgement was lost"))
    .mockResolvedValue({ kind: "action", ok: true, message: "Council running", effects: [] });
  try {
    window.location.hash = "#/sessions";
    const view = render(<App connection={{ mode: "demo", client, label: "Council fixture", dispose: () => client.close() }} />);
    const box = await waitFor(() => within(view.container.querySelector('section[aria-label="New session"]')!).getByLabelText("Message"));
    const form = within(box.closest("form")!);
    type(box, "/council");
    await form.findByText("/council");
    type(box, "/council Explain the deployment");
    fireEvent.click(form.getByRole("button", { name: "Send" }));
    const submit = await form.findByRole("button", { name: "Send to Council" });
    await waitFor(() => expect((submit as HTMLButtonElement).disabled).toBe(false));
    expect(create).not.toHaveBeenCalled();
    fireEvent.click(submit);
    await waitFor(() => expect(run).toHaveBeenCalledTimes(1));
    await waitFor(() => expect((submit as HTMLButtonElement).disabled).toBe(false));
    fireEvent.click(submit);

    const sessionId = create.mock.calls[0]?.[0]?.sessionId;
    expect(sessionId).toBeDefined();
    await waitFor(() => expect(window.location.hash).toContain(`/sessions/${sessionId}`));
    expect(create.mock.calls.map(([input]) => input?.sessionId)).toEqual([sessionId, sessionId]);
    expect(run.mock.calls.map(([input]) => input)).toEqual(Array.from({ length: 2 }, () => ({
      sessionId, command: "council:run", confirmed: true, arguments: { focus: "Explain the deployment", context: "", preset: "ask", members: 3, request_id: sessionId },
    })));
    expect(turn).not.toHaveBeenCalled();
  } finally { cleanup(); list.mockRestore(); collection.mockRestore(); create.mockRestore(); turn.mockRestore(); run.mockRestore(); await client.close(); }
}, 20000);

test("a Council member’s question follows the starting input in the transcript", async () => {
  const { client } = createDemoBackend({ validate: true });
  const list = offerCouncil(client);
  const collection = spyOn(client.pluginData, "collection").mockReturnValue({
    all: async function* ({ scopeId }: { scopeId?: string }) {
      if (scopeId === undefined) return;
      const { session } = await client.sessions.get({ sessionId: scopeId });
      const data: CouncilRun = {
        id: "council-run", focus: "Check the deployment", preset: builtInPreset("code-plan", "test:model")!, startedAt: 1,
        brief: { context: "", origin: { timelineId: session.activeTimelineId!, turnId: null } },
        state: { phase: RunPhase.Deliberating, members: [{ status: MemberStatus.Pending }] },
        questions: [{ id: "question-one", status: CouncilQuestionStatus.Pending, text: "Which environment?", afterTurnId: null, askedAt: 2, memberIndex: 0 }],
      };
      yield { data };
    },
  } as never);
  const run = spyOn(client.commands, "run").mockResolvedValue({ kind: "action", ok: true, message: "Reply sent to Council", effects: [] });
  try {
    const ui = await chat(false, [], { connection: { mode: "demo", client, label: "Council fixture", dispose: () => client.close() } });
    const start = await ui.view.findByText("Starting Council");
    const question = await ui.view.findByText("Which environment?");
    expect(start.compareDocumentPosition(question) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(ui.form.queryByText("Which environment?")).toBeNull();
    type(ui.view.getByLabelText("Reply to Council"), "Staging");
    fireEvent.click(ui.view.getByRole("button", { name: "Reply to Council" }));
    await waitFor(() => expect(run).toHaveBeenCalledWith({ sessionId: ui.sessionId, command: "council:reply", arguments: { run: "council-run", question: "question-one", text: "Staging" } }));
  } finally { cleanup(); list.mockRestore(); collection.mockRestore(); run.mockRestore(); await client.close(); }
}, 20000);
