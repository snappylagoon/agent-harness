// The fake-engine proof of the computer loop (docs/COMPUTER.md): the plugin `computer-tools` on a kernel, the fake native engine as the port, and a scripted
// model turn (a fixed list of tool calls, no model). tests/e2e/ComputerSkill.test.ts checks it with tables; scripts/ComputerLive.ts prints it step by step.
import { AiToolInvocationSchema, aiToolListEverything } from "@agent-harness/agent/tools";
import { AiCallerSchema, ComputerGrantMode, ComputerRefusalCode } from "@agent-harness/core";
import { bootHarness } from "@agent-harness/kernel";
import type { IKernel } from "@agent-harness/kernel";
import { ComputerPlugin, ComputerTool } from "@agent-harness/plugin-computer-tools";
import { pluginTurnTools } from "../../packages/host/src/PluginTurnTools";
import { FakeComputerEngine, fakeComputerPort } from "../fixtures/computer-fake/Engine";
import type { FakeAction } from "../fixtures/computer-fake/Engine";

/** The skill and the agent of the loop. */
export const COMPUTER_SKILL_NAME = "computer-requests";
export const COMPUTER_AGENT_NAME = "computer-operator";
const PLUGIN_ROW = { id: ComputerPlugin.Name, module: "@agent-harness/plugin-computer-tools/Tools" };
const SESSION = { id: "s1" };
const ann = AiCallerSchema.parse({ id: "ann" });

/** The text of one tool outcome (the model-facing view). */
export const outcomeText = (outcome: unknown): string => {
  const value = outcome as { output?: unknown } | undefined;
  return typeof value?.output === "string" ? value.output : JSON.stringify(outcome);
};

/** A fake engine that refuses every drive action (click, type, key) with `code`, as the grant or the gate would. */
export class RefusingEngine extends FakeComputerEngine {
  constructor(private readonly code: string) {
    super();
  }
  override run(action: FakeAction, targetId?: string) {
    if (["click", "type", "key"].includes(action.kind)) {
      return { ...(targetId === undefined ? {} : { targetId }), receipt: { kind: "refused", code: this.code } } as ReturnType<FakeComputerEngine["run"]>;
    }
    return super.run(action, targetId);
  }
}

export interface Loop {
  invoke(tool: string, input?: Record<string, unknown>): Promise<string>;
  /** The actions the fake engine acted on. */
  readonly engine: FakeComputerEngine;
  dispose(): Promise<void>;
}

/** The plugin on a kernel with the fake engine as the computer port, and the turn tools of one session. */
export async function openLoop(engine: FakeComputerEngine = new FakeComputerEngine()): Promise<Loop> {
  const kernel: IKernel = await bootHarness({ plugins: [PLUGIN_ROW] as never });
  (kernel.root as unknown as { provide(key: string, value: unknown): void }).provide("computerAutomation", fakeComputerPort(engine));
  const plugged = await pluginTurnTools(kernel, SESSION);
  if (plugged.runtime === undefined) throw new Error("the computer-tools plugin offered no tools");
  const runtime = plugged.runtime;
  await runtime.tools(aiToolListEverything() as never);
  return {
    engine,
    async invoke(tool, input = {}) {
      const call = AiToolInvocationSchema.parse({ callId: `c_${tool}`, tool, input, enabled: aiToolListEverything(), caller: ann, conversationId: SESSION.id });
      return outcomeText(await runtime.invoke(call));
    },
    async dispose() {
      await runtime.aclose?.();
      await kernel.dispose();
    },
  };
}

const grab = (text: string, pattern: RegExp, what: string): string => {
  const found = pattern.exec(text)?.[1];
  if (found === undefined) throw new Error(`no ${what} in the tool view`);
  return found;
};

export interface Step {
  readonly tool: string;
  readonly ok: boolean;
  readonly text: string;
}

/** The scripted turn: apps, attach, snapshot, click, type, key, screenshot, close. Each step reads the ids the earlier view gave. */
export async function* scriptedTurn(loop: Loop): AsyncGenerator<Step> {
  const step = async (tool: string, input: Record<string, unknown>, expect: string): Promise<Step> => {
    const text = await loop.invoke(tool, input);
    return { tool, text, ok: text.includes(expect) };
  };
  const apps = await step(ComputerTool.Apps, {}, "window_id");
  yield apps;
  const attach = await step(ComputerTool.Attach, { window_id: grab(apps.text, /"window_id":"(\w+)"/, "window_id"), mode: ComputerGrantMode.Drive }, '"attached"');
  yield attach;
  const base = { target_id: grab(attach.text, /"target_id":"(\w+)"/, "target_id"), expected_target_epoch: Number(grab(attach.text, /"target_epoch":(\d+)/, "target_epoch")) };
  const snap = await step(ComputerTool.Snapshot, base, "element_ref");
  yield snap;
  const element = { ...base, snapshot_id: grab(snap.text, /"snapshot_id":"(\w+)"/, "snapshot_id"), element_ref: grab(snap.text, /"element_ref":"(\w+)"/, "element_ref") };
  yield await step(ComputerTool.Click, element, '"acted"');
  yield await step(ComputerTool.Type, { ...element, text: "hello" }, '"acted"');
  yield await step(ComputerTool.Key, { ...base, key: "Enter" }, '"acted"');
  yield await step(ComputerTool.Screenshot, base, '"screenshot"');
  yield await step(ComputerTool.Close, base, '"closed"');
}

/** The refusal code a drive action ends with on an engine that refuses it, from the click of the scripted turn. */
export async function refusedClick(code: string): Promise<string> {
  const loop = await openLoop(new RefusingEngine(code));
  try {
    const steps: Step[] = [];
    for await (const one of scriptedTurn(loop)) {
      steps.push(one);
      if (one.tool === ComputerTool.Click) return one.text;
    }
    return "";
  } finally {
    await loop.dispose();
  }
}

export const REFUSAL_CODES = [ComputerRefusalCode.ModeObserveOnly, ComputerRefusalCode.PasswordField, ComputerRefusalCode.GateDenied] as const;
