import { afterEach, describe, expect, spyOn, test } from "bun:test";
import { cleanup, fireEvent, releaseDom, waitFor } from "./Dom";
import { createDemoBackend } from "@agent-harness/app/demo/Backend";
import { chat, type } from "./ComposerUi";
import { RunPhase } from "@agent-harness/plugin-council/Ui";
import type { RunState } from "@agent-harness/plugin-council/Ui";
import { activeCouncil, councilArguments } from "@agent-harness/app/features/council/Council";
import { AgentBlockKind, parseAgentBlock } from "@agent-harness/app/features/chat/AgentBlocks";

releaseDom();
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
    expect(councilArguments('Review "C:\\work"\nthen discuss members=8', "ask", 2)).toBe('preset="ask" members=2 focus="Review \\"C:\\\\work\\"\nthen discuss members=8"');
  });

  test("leaves malformed Council blocks as text", () => {
    const text = "<council_result job=run-1>unfinished";
    expect(parseAgentBlock(text)).toEqual({ block: null, rest: text });
  });
});

test("composer member choice dispatches a named Council run with the focus", async () => {
  const demo = createDemoBackend({ validate: true });
  const client = demo.client;
  const originalList = client.commands.list.bind(client.commands);
  const list = spyOn(client.commands, "list").mockImplementation(async (params, options) => {
    const result = await originalList(params, options);
    return { ...result, items: [...result.items, { ...result.items[0]!, id: "council", name: "council", kind: "action", plugin: "council", enabled: true, allowed: true, standing: "active" }] };
  });
  const collection = spyOn(client.pluginData, "collection").mockReturnValue({
    all: async function* () {}, list: async () => ({ items: [], nextCursor: null }),
  } as never);
  const run = spyOn(client.commands, "run").mockResolvedValue({ kind: "action", ok: true, message: "Council running", effects: [] });
  try {
    const ui = await chat(false, [], { connection: { mode: "demo", client, label: "Council fixture", dispose: () => client.close() } });
    type(ui.box, "/council Review the migration");
    const count = await waitFor(() => ui.form.getByLabelText("Council members") as HTMLSelectElement);
    await waitFor(() => expect(count.disabled).toBe(false));
    fireEvent.change(count, { target: { value: "2" } });
    fireEvent.click(ui.form.getByRole("button", { name: "Send" }));
    await waitFor(() => expect(run).toHaveBeenCalledWith({ sessionId: ui.sessionId, command: "council:run", arguments: 'preset="ask" members=2 focus="Review the migration"' }));
  } finally { cleanup(); list.mockRestore(); collection.mockRestore(); run.mockRestore(); await client.close(); }
}, 20000);
