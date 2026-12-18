import { describe, expect, test } from "bun:test";

import { AiToolInvocationSchema, aiToolListEverything } from "@agent-harness/agent/tools";
import { AiCallerSchema, ComputerActionKind, ComputerRefusalCode } from "@agent-harness/core";
import { ComputerTool, computerRefusalText, computerToolAccess } from "@agent-harness/plugin-computer-tools";
import { computerTurnTools } from "@agent-harness/plugin-computer-tools/Tools";

import { FAKE_PNG, FakeComputerEngine, fakeComputerPort } from "../fixtures/computer-fake/Engine";
import type { FakeWindow } from "../fixtures/computer-fake/Engine";

// The drive tools (click, type, key) of `computer-tools`: the strict input schemas, the canonical action handed to the port and the receipt view.

const ann = AiCallerSchema.parse({ id: "ann" });
const SESSION = { id: "00000000-0000-0000-0000-000000000001" };
const WINDOWS: readonly FakeWindow[] = [{ windowId: "w1", processId: 1, title: "Notes", processName: "notes.exe", tree: { role: "window", name: "Notes", children: [{ role: "edit", name: "Body" }, { role: "edit", name: "Pass", password: true }] } }];
const callOf = (tool: string, input: Record<string, unknown>) => AiToolInvocationSchema.parse({ callId: `c_${tool}`, tool, input, enabled: aiToolListEverything(), caller: ann, conversationId: SESSION.id.replaceAll("-", "") });

/** A turn with the window attached and snapshotted (target t1, epoch 1, snapshot s2, refs e1 and e2). */
async function ready(options: { uncertain?: boolean } = {}, pixels?: { readonly pixels?: boolean }) {
  const engine = new FakeComputerEngine(WINDOWS, options);
  const port = fakeComputerPort(engine, undefined, pixels);
  const turn = computerTurnTools(port, SESSION, "t1");
  await turn.tools.invoke(callOf(ComputerTool.Attach, { window_id: "w1", mode: "drive" }));
  await turn.tools.invoke(callOf(ComputerTool.Snapshot, { target_id: "t1", expected_target_epoch: 1 }));
  return { engine, port, turn };
}
const BASE = { target_id: "t1", expected_target_epoch: 1 };
const ELEMENT = { ...BASE, snapshot_id: "s2", element_ref: "e1" };
const out = (outcome: unknown): string => { const value = outcome as { output?: string; message?: string }; return typeof value.output === "string" ? value.output : JSON.stringify(outcome); };

describe("input schemas", () => {
  test.each([
    ["click ok", ComputerTool.Click, ELEMENT, true],
    ["click without element_ref", ComputerTool.Click, BASE, false],
    ["click extra key", ComputerTool.Click, { ...ELEMENT, x: 1 }, false],
    ["click epoch is a string", ComputerTool.Click, { ...ELEMENT, expected_target_epoch: "1" }, false],
    ["type ok", ComputerTool.Type, { ...ELEMENT, text: "hi" }, true],
    ["type empty text", ComputerTool.Type, { ...ELEMENT, text: "" }, false],
    ["type text too long", ComputerTool.Type, { ...ELEMENT, text: "a".repeat(4097) }, false],
    ["type text is a number", ComputerTool.Type, { ...ELEMENT, text: 5 }, false],
    ["type lone surrogate", ComputerTool.Type, { ...ELEMENT, text: "a\ud800" }, false],
    ["key ok", ComputerTool.Key, { ...BASE, key: "Ctrl+S" }, true],
    ["key empty", ComputerTool.Key, { ...BASE, key: "" }, false],
    ["key too long", ComputerTool.Key, { ...BASE, key: "k".repeat(65) }, false],
    ["key extra element_ref", ComputerTool.Key, { ...BASE, key: "a", element_ref: "e1" }, false],
  ] as const)("%s", async (_name, tool, input, valid) => {
    const { engine, turn } = await ready();
    const outcome = await turn.tools.invoke(callOf(tool, input));
    expect(out(outcome).includes('"acted"')).toBe(valid);
    expect(engine.acted.length).toBe(valid ? 1 : 0);
  });
});

test("the canonical action of each drive tool", async () => {
  const { port, turn } = await ready();
  await turn.tools.invoke(callOf(ComputerTool.Click, ELEMENT));
  await turn.tools.invoke(callOf(ComputerTool.Type, { ...ELEMENT, text: "hi" }));
  await turn.tools.invoke(callOf(ComputerTool.Key, { ...BASE, key: "Enter" }));
  expect(port.prepared.slice(2)).toEqual([
    { kind: ComputerActionKind.Click, expectedTargetEpoch: 1, snapshotId: "s2", elementRef: "e1" },
    { kind: ComputerActionKind.Type, expectedTargetEpoch: 1, snapshotId: "s2", elementRef: "e1", text: "hi" },
    { kind: ComputerActionKind.Key, expectedTargetEpoch: 1, key: "Enter" },
  ]);
});

describe("the receipt view", () => {
  test.each([
    ["acted", {}, ComputerTool.Click, ELEMENT, ['"outcome":"acted"', '"target_epoch":1']],
    ["stale element", {}, ComputerTool.Click, { ...ELEMENT, element_ref: "e9" }, ['"outcome":"refused"', ComputerRefusalCode.StaleElement]],
    ["stale target", {}, ComputerTool.Key, { ...BASE, expected_target_epoch: 7, key: "a" }, ['"outcome":"refused"', ComputerRefusalCode.StaleTarget]],
    ["password field", {}, ComputerTool.Type, { ...ELEMENT, element_ref: "e2", text: "x" }, ['"outcome":"refused"', ComputerRefusalCode.PasswordField]],
    ["uncertain", { uncertain: true }, ComputerTool.Click, ELEMENT, ['"outcome":"uncertain"', "never replay"]],
  ] as const)("%s", async (_name, options, tool, input, expected) => {
    const { turn } = await ready(options);
    const text = out(await turn.tools.invoke(callOf(tool, input)));
    for (const part of expected) expect(text).toContain(part);
  });

  test("the typed text never appears in the view", async () => {
    const { turn } = await ready();
    const text = out(await turn.tools.invoke(callOf(ComputerTool.Type, { ...ELEMENT, text: "{{secret:bank}} and plain-text-marker" })));
    expect(text).not.toContain("bank");
    expect(text).not.toContain("plain-text-marker");
  });
});

test("an unknown secret placeholder is refused early, before the port prepares", async () => {
  const engine = new FakeComputerEngine(WINDOWS);
  const port = { ...fakeComputerPort(engine), checkSecrets: (text: string) => { if (text.includes("{{secret:nope}}")) throw new Error("rule: unknown secret"); } };
  const turn = computerTurnTools(port, SESSION, "t1");
  const text = out(await turn.tools.invoke(callOf(ComputerTool.Type, { ...ELEMENT, text: "{{secret:nope}}" })));
  expect(text).toContain("unknown secret");
  expect(engine.acted.length).toBe(0);
});

describe("the refusal text", () => {
  test.each([
    ["rule: gate_denied: payment pages", "name the rule"],
    ["rule: mode_drive_unavailable", "use observe"],
    ["rule: computer_unavailable: os", "not available"],
  ] as const)("%s", (message, hint) => {
    const text = computerRefusalText(new Error(message));
    expect(text).toContain(hint);
    expect(text).toContain("No successful action is implied");
  });
});

describe("computer_screenshot", () => {
  const files = (outcome: unknown) => (outcome as { files?: { mediaType: string; source: { data: Uint8Array } }[] }).files ?? [];
  test("is a read tool with the target input of snapshot", async () => {
    expect(computerToolAccess(ComputerTool.Screenshot)).toBe("read");
    const { port, turn } = await ready();
    await turn.tools.invoke(callOf(ComputerTool.Screenshot, BASE));
    expect(port.prepared.at(-1)).toEqual({ kind: ComputerActionKind.Screenshot, expectedTargetEpoch: 1 });
    expect(out(await turn.tools.invoke(callOf(ComputerTool.Screenshot, { ...BASE, x: 1 }))).includes('"screenshot"')).toBe(false);
  });

  test("pixels allowed: the manifest text and one PNG file", async () => {
    const { turn } = await ready({}, { pixels: true });
    const outcome = await turn.tools.invoke(callOf(ComputerTool.Screenshot, BASE));
    const text = out(outcome);
    for (const part of ['"outcome":"screenshot"', '"capture_id":"cc_', '"media_type":"image/png"', '"width":1']) expect(text).toContain(part);
    expect(files(outcome).map((file) => file.mediaType)).toEqual(["image/png"]);
    expect(Buffer.from(files(outcome)[0]!.source.data).equals(Buffer.from(FAKE_PNG))).toBe(true);
  });

  test("pixels null: the manifest only", async () => {
    const { turn } = await ready({}, { pixels: false });
    const outcome = await turn.tools.invoke(callOf(ComputerTool.Screenshot, BASE));
    expect(out(outcome)).toContain('"capture_id":"cc_');
    expect(files(outcome)).toEqual([]);
  });

  test("pixels throws: the manifest only, never an error", async () => {
    const { port } = await ready({}, { pixels: true });
    const begin = port.begin.bind(port);
    port.begin = ((...args: Parameters<typeof begin>) => { const found = begin(...args); return "unavailable" in found ? found : { ...found, pixels: async () => { throw new Error("boom"); } }; }) as typeof port.begin;
    const turn2 = computerTurnTools(port, SESSION, "t2");
    const outcome = await turn2.tools.invoke(callOf(ComputerTool.Screenshot, { target_id: "t1", expected_target_epoch: 1 }));
    expect(out(outcome)).toContain('"outcome":"screenshot"');
    expect(files(outcome)).toEqual([]);
  });

  test("a refused capture gives the refusal and no file", async () => {
    const { turn } = await ready({}, { pixels: true });
    const outcome = await turn.tools.invoke(callOf(ComputerTool.Screenshot, { ...BASE, expected_target_epoch: 7 }));
    expect(out(outcome)).toContain(ComputerRefusalCode.StaleTarget);
    expect(files(outcome)).toEqual([]);
  });
});
