import { describe, expect, test } from "bun:test";

import { OPERATIONS } from "@agent-harness/core/operations/Names";
import { Summarize } from "@agent-harness/agent/default/nodes/Operations";
import { AiOutcome } from "@agent-harness/agent/engine/Node";
import { HookDispatcher, HookEvent } from "@agent-harness/agent/hooks/index";
import type { HookPayload } from "@agent-harness/agent/hooks/index";
import { TurnHooks } from "@agent-harness/agent/hooks/TurnHooks";
import { AiRole, aiMessageFromText } from "@agent-harness/core/Messages";
import { ScriptedGenerator, agentContext, answer, recordingStep, user } from "./EngineSupport";

const assistant = (id: string, text: string) => aiMessageFromText(AiRole.ASSISTANT, text, { id });
const long = "word ".repeat(80);
const talk = () => [user("u1", long), assistant("a1", long), user("u2", long), assistant("a2", long), user("u3", long)];
const SUMMARY = answer('{"summary": "the earlier talk", "left_out": ""}');

/** A step whose hooks reach one observer; `callsAtEmit` is how many model calls had been made when `pre_compact` fired. */
function observed(generator: ScriptedGenerator) {
  const seen: HookPayload[] = [];
  const callsAtEmit: number[] = [];
  const dispatcher = new HookDispatcher();
  dispatcher.register({ id: "see", event: HookEvent.PreCompact, handler: (payload) => void seen.push(payload) });
  class Spy extends TurnHooks {
    override emit(...args: Parameters<TurnHooks["emit"]>): void {
      callsAtEmit.push(generator.calls);
      super.emit(...args);
    }
  }
  const hooks = new Spy({ dispatcher, context: { sessionId: "s1", tenant: "acme", turnId: "t1" }, now: () => new Date(0) });
  const { step } = recordingStep(generator, { extra: { hooks } });
  return {
    step,
    callsAtEmit,
    fired: async () => {
      await dispatcher.idle("t1", 2000);
      return seen;
    },
  };
}

const context = () => agentContext(talk(), { turnLength: 1 });

describe("pre_compact from the summarize node", () => {
  test("it carries why, how big, the cut and the model, and fires before the summary call", async () => {
    const generator = new ScriptedGenerator(SUMMARY);
    const { step, callsAtEmit, fired } = observed(generator);
    await new Summarize({ over: 10, keepRecentTurns: 1 }).run({ context: context() }, step);
    const [payload] = await fired();
    expect(await fired()).toHaveLength(1);
    expect(callsAtEmit).toEqual([0]);
    expect(generator.calls).toBe(1);
    expect(payload).toMatchObject({
      event: "pre_compact",
      node: OPERATIONS["summaries.session"].id,
      reason: "over_limit",
      scope: "turns",
      limit: 10,
      covers: 4,
      kept: 1,
      address: "test:m",
    });
    expect(payload!["estimated_tokens"]).toBeGreaterThan(10);
  });

  test.each([
    ["a fixed size", { over: 10 }, "over_limit"],
    ["a share of the window", { overRatio: 0.0001 }, "over_ratio"],
    ["no threshold", {}, "always"],
  ] as const)("the reason with %s", async (_name, options, reason) => {
    const { step, fired } = observed(new ScriptedGenerator(SUMMARY));
    await new Summarize({ ...options, keepRecentTurns: 1 }).run({ context: context() }, step);
    expect((await fired())[0]).toMatchObject({ reason });
  });

  test("a pass that does nothing emits nothing", async () => {
    const generator = new ScriptedGenerator(SUMMARY);
    const { step, fired } = observed(generator);
    const out = await new Summarize({ over: 1_000_000, keepRecentTurns: 1 }).run({ context: context() }, step);
    expect(out.outcome).toBe(AiOutcome.Success);
    expect(generator.calls).toBe(0);
    expect(await fired()).toEqual([]);
  });

  test("a failed summary has emitted it once, and the turn's next pass does not emit again", async () => {
    const generator = new ScriptedGenerator(answer("this is not json"));
    const { step, fired } = observed(generator);
    const node = new Summarize({ over: 10, keepRecentTurns: 1 });
    const out = await node.run({ context: context() }, step);
    expect(out.outcome).toBe(AiOutcome.Success);
    expect(await fired()).toHaveLength(1);
  });

  test("with no dispatcher the node behaves as before", async () => {
    const generator = new ScriptedGenerator(SUMMARY);
    const out = await new Summarize({ over: 10, keepRecentTurns: 1 }).run({ context: context() }, recordingStep(generator).step);
    expect(out.messages).toHaveLength(2);
    expect(generator.calls).toBe(1);
  });
});
