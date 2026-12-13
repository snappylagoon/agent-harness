import { describe, expect, test } from "bun:test";

import { ManualClock } from "@agent-harness/core/Clock";
import { AiStopReason, AiTurnSchema, AiUsageSchema } from "@agent-harness/core/generation/index";
import { AiRole } from "@agent-harness/core/Messages";
import { AiEmitter } from "@agent-harness/agent/events/Emitter";
import type { AiAgentEvent } from "@agent-harness/agent/events/Kinds";
import { HookDispatcher, HookEvent, HookFailure, HookKind, TurnHooks, hookRecorderFor } from "@agent-harness/agent/hooks/index";
import type { HookDecision, HookHandler, HookPayload } from "@agent-harness/agent/hooks/index";
import { AiToolAccess, AiToolSpecSchema, aiToolCompleted } from "@agent-harness/agent/tools/Contract";
import type { AiToolSpec } from "@agent-harness/agent/tools/Contract";
import { AT, ScriptedGenerator, answer, eventsOf, toolCall } from "./EngineSupport";
import { FakeRuntime, runDefault } from "./DefaultSupport";
import { approverSaying } from "./harnessSupport";

const caller = { id: "ana", name: null, kind: "user" as const };

/** A runtime whose `lookup` needs a string `q`, so a hook's new input can fail its schema. */
class Strict extends FakeRuntime {
  override async tools(): Promise<AiToolSpec[]> {
    const lookup = AiToolSpecSchema.parse({
      tool: { name: "lookup", description: "look up", inputSchema: { type: "object", properties: { q: { type: "string" } }, required: ["q"] } },
      access: AiToolAccess.Read,
    });
    return [lookup, ...(await super.tools()).filter((spec) => spec.tool.name !== "lookup")];
  }
}

const runtime = (output = "found"): Strict => new Strict(() => aiToolCompleted(output));

/** A model answer asking for several `lookup`s at once: one per id and `q`. */
const lookups = (...queries: readonly (readonly [string, string])[]) =>
  AiTurnSchema.parse({
    message: {
      id: null,
      role: AiRole.ASSISTANT,
      content: queries.map(([id, q]) => ({ kind: "tool_use", toolUseId: id, name: "lookup", input: { q } })),
    },
    stopReason: AiStopReason.ToolUse,
    usage: AiUsageSchema.parse({ inputTokens: 1, outputTokens: 1 }),
  });

type Script = ConstructorParameters<typeof ScriptedGenerator>;

/** A turn of the default graph with hooks registered by `register`: what the turn recorded, and the tool message. */
async function turn(
  ran: FakeRuntime,
  script: Script,
  register: (dispatcher: HookDispatcher) => void,
  extra: Parameters<typeof runDefault>[2] = {},
  canApprove = false,
) {
  const clock = new ManualClock(AT);
  const dispatcher = new HookDispatcher();
  register(dispatcher);
  const events: AiAgentEvent[] = [];
  const emit = new AiEmitter({ agentId: "agt-1", turnId: "t1", clock, sinks: [(event) => void events.push(event)] });
  const hooks = new TurnHooks({
    dispatcher,
    context: { sessionId: "s1", tenant: "acme", turnId: "t1" },
    now: () => clock.now(),
    seq: () => emit.seq,
    record: hookRecorderFor(emit),
  });
  const run = await runDefault(ran, new ScriptedGenerator(...script), { hooks, emit, caller, ...extra }, canApprove);
  await dispatcher.idle("t1", 2000);
  const toolMessage = run.result.context.turn.messages.find((m) => m.role === AiRole.TOOL);
  return { ...run, events, toolMessage };
}

const gate =
  (event: string, handler: HookHandler, id = "g") =>
  (d: HookDispatcher): void => void d.register({ id, event: event as never, handler, kind: HookKind.Gate });
const observe =
  (event: string, seen: HookPayload[]) =>
  (d: HookDispatcher): void => void d.register({ id: `see_${event}`, event: event as never, handler: (payload) => void seen.push(payload) });
const says = (decision: HookDecision): HookHandler => () => decision;
const resultOf = (message: { content: readonly unknown[] } | undefined, at = 0): { output: string; isError: boolean } =>
  message?.content[at] as { output: string; isError: boolean };

const lookup = (): Script => [toolCall("lookup", { input: { q: "x" } }), answer("ok")];
const save = (): Script => [toolCall("save"), answer("ok")];

describe("pre_tool_use", () => {
  test("the payload is the call", async () => {
    const seen: HookPayload[] = [];
    await turn(runtime(), lookup(), observe(HookEvent.PreToolUse, seen));
    expect(seen).toMatchObject([
      { event: "pre_tool_use", session_id: "s1", tenant: "acme", turn_id: "t1", tool_name: "lookup", tool_use_id: "tu-1", tool_input: { q: "x" }, access: "read" },
    ]);
  });

  test("a block: the call does not run, the model reads hook_blocked and the reason, the hook is recorded", async () => {
    const ran = runtime();
    const { toolMessage, events } = await turn(ran, lookup(), gate(HookEvent.PreToolUse, says({ decision: "block", reason: "no lookups today" })));
    expect(ran.invoked).toEqual([]);
    expect(resultOf(toolMessage).isError).toBe(true);
    expect(resultOf(toolMessage).output).toContain("no lookups today");
    expect(resultOf(toolMessage).output).toContain("hook_blocked");
    expect(events.map((event) => event.kind).filter((kind) => kind.startsWith("hook."))).toEqual(["hook.started", "hook.completed"]);
  });

  test.each([
    [HookFailure.Closed, 0],
    [HookFailure.Open, 1],
  ])("a gate that throws, failure %s: the call runs %i time(s)", async (failure, runs) => {
    const ran = runtime();
    const boom: HookHandler = () => {
      throw new Error("boom");
    };
    await turn(ran, lookup(), (d) => void d.register({ id: "bad", event: HookEvent.PreToolUse, handler: boom, kind: HookKind.Gate, failure }));
    expect(ran.invoked).toHaveLength(runs);
  });

  test("a modified input is what runs; the model's own stays in its message", async () => {
    const inputs: unknown[] = [];
    const ran = new Strict((call) => (inputs.push(call.input), aiToolCompleted("found")));
    const { result } = await turn(ran, lookup(), gate(HookEvent.PreToolUse, says({ modified_input: { q: "safe" } })));
    expect(inputs).toEqual([{ q: "safe" }]);
    const asked = result.context.turn.messages.flatMap((m) => m.content).find((c) => c.kind === "tool_use");
    expect(asked).toMatchObject({ input: { q: "x" } });
  });

  test("a modified input that does not fit the tool's schema is a block with the reason", async () => {
    const ran = runtime();
    const { toolMessage } = await turn(ran, lookup(), gate(HookEvent.PreToolUse, says({ modified_input: { q: 5 } })));
    expect(ran.invoked).toEqual([]);
    expect(resultOf(toolMessage).output).toContain("does not fit");
  });

  test("ask makes a read take the approval route", async () => {
    const asked: unknown[] = [];
    const ran = runtime();
    await turn(ran, lookup(), gate(HookEvent.PreToolUse, says({ decision: "ask" })), { approver: approverSaying(true, asked as never[]) }, true);
    expect(asked).toHaveLength(1);
    expect(ran.invoked).toEqual(["lookup"]);
  });

  test("allow never skips the approver of a write", async () => {
    const asked: unknown[] = [];
    const ran = runtime();
    await turn(ran, save(), gate(HookEvent.PreToolUse, says({ decision: "allow" })), { approver: approverSaying(false, asked as never[]) }, true);
    expect(asked).toHaveLength(1);
    expect(ran.invoked).toEqual([]);
  });

  test("no dispatcher: a call runs as it always did", async () => {
    const ran = runtime();
    const { result } = await runDefault(ran, new ScriptedGenerator(...lookup()));
    expect(ran.invoked).toEqual(["lookup"]);
    expect(result.status).toBe("completed");
  });
});

describe("permission_request", () => {
  test("allow approves, recorded as an automatic approval by auto:hook; no person is asked", async () => {
    const asked: unknown[] = [];
    const ran = runtime();
    const { events } = await turn(ran, save(), gate(HookEvent.PermissionRequest, says({ decision: "allow" })), { approver: approverSaying(false, asked as never[]) }, true);
    expect(asked).toEqual([]);
    expect(ran.invoked).toEqual(["save"]);
    expect(eventsOf(events, "tool.approval_accepted").map((e) => [e.decidedBy, e.automatic])).toEqual([["auto:hook", true]]);
  });

  test("block denies, the model reads the reason, and the loop goes on", async () => {
    const ran = runtime();
    const { toolMessage, result } = await turn(ran, save(), gate(HookEvent.PermissionRequest, says({ decision: "block", reason: "not now" })), { approver: approverSaying(true) }, true);
    expect(ran.invoked).toEqual([]);
    expect(result.status).toBe("completed");
    expect(resultOf(toolMessage).output).toContain("not now");
  });

  test.each(["ask", "defer"] as const)("%s goes on to the person, who is asked once", async (decision) => {
    const asked: unknown[] = [];
    const seen: HookPayload[] = [];
    const ran = runtime();
    await turn(
      ran,
      save(),
      (d) => {
        gate(HookEvent.PermissionRequest, says({ decision }))(d);
        observe(HookEvent.PermissionRequest, seen)(d);
      },
      { approver: approverSaying(true, asked as never[]) },
      true,
    );
    expect(asked).toHaveLength(1);
    expect(ran.invoked).toEqual(["save"]);
    expect(seen).toMatchObject([{ via: "tool_approval", tool_name: "save", access: "write", ask_id: "approve:tu-1" }]);
  });
});

describe("post_tool_use", () => {
  test("the payload carries the output as the runtime left it", async () => {
    const seen: HookPayload[] = [];
    await turn(runtime("found it"), lookup(), observe(HookEvent.PostToolUse, seen));
    expect(seen).toMatchObject([{ event: "post_tool_use", tool_name: "lookup", tool_input: { q: "x" }, tool_response: "found it" }]);
  });

  test.each<[string, HookDecision, string, boolean]>([
    ["modify replaces the output", { modified_output: "clean" }, "clean", false],
    ["block replaces it by the refusal", { decision: "block", reason: "secret" }, "secret", true],
    ["additional_context is a separate note", { additional_context: "mind the date" }, "found\n\n[note from a hook] mind the date", false],
  ])("%s", async (_name, decision, output, isError) => {
    const { toolMessage } = await turn(runtime(), lookup(), gate(HookEvent.PostToolUse, says(decision)));
    const result = resultOf(toolMessage);
    expect(result.isError).toBe(isError);
    expect(result.output).toContain(output);
    if (isError) {
      expect(result.output).toContain("hook_blocked");
    }
  });

  test("the order is pre, permission, run, post", async () => {
    const order: string[] = [];
    const ran = new Strict(() => (order.push("run"), aiToolCompleted("done")));
    const mark =
      (name: string): HookHandler =>
      () =>
        void order.push(name);
    await turn(
      ran,
      save(),
      (d) => {
        gate(HookEvent.PreToolUse, mark("pre"))(d);
        gate(HookEvent.PermissionRequest, mark("permission"), "p")(d);
        gate(HookEvent.PostToolUse, mark("post"), "q")(d);
      },
      { approver: approverSaying(true) },
      true,
    );
    expect(order).toEqual(["pre", "permission", "run", "post"]);
  });
});

describe("post_tool_batch and the parallel batch", () => {
  test("once per batch, with the counts of the calls and of those a hook blocked", async () => {
    const seen: HookPayload[] = [];
    await turn(runtime(), [lookups(["a", "ok"], ["b", "block me"]), answer("done")], (d) => {
      observe(HookEvent.PostToolBatch, seen)(d);
      gate(HookEvent.PreToolUse, (payload) => ((payload["tool_input"] as { q: string }).q === "block me" ? { decision: "block", reason: "no" } : undefined))(d);
    });
    expect(seen).toHaveLength(1);
    expect(seen[0]).toMatchObject({ call_count: 2, tool_names: ["lookup", "lookup"], failed: 0, blocked: 1 });
  });

  test("the gates of two calls run side by side: neither waits for the other", async () => {
    const started: string[] = [];
    let release: () => void = () => undefined;
    const open = new Promise<void>((resolve) => (release = resolve));
    const slow: HookHandler = async (payload) => {
      started.push(String(payload["tool_use_id"]));
      if (started.length === 2) {
        release();
      }
      await open;
      return undefined;
    };
    const ran = runtime();
    await turn(ran, [lookups(["a", "1"], ["b", "2"]), answer("ok")], gate(HookEvent.PreToolUse, slow));
    expect(started.sort()).toEqual(["a", "b"]);
    expect(ran.invoked).toHaveLength(2);
  });
});
