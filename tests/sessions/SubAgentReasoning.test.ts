import { expect, test } from "bun:test";
import { AiDelegateRefused } from "@agent-harness/agent";
import type { IAiDelegateRunner } from "@agent-harness/agent/Delegates";
import { AiErrorCode, type AiReasoningEffort } from "@agent-harness/core";
import { defaultClient } from "@agent-harness/core/bindings/Defaults";
import { isAiCallError } from "@agent-harness/core/generation/Result";
import { checkChat } from "@agent-harness/core/Execution";
import { childReasoningSelection } from "@agent-harness/sessions/services/ChildReasoning";
import { SessionDelegateRunner } from "@agent-harness/sessions/services/SessionSubAgents";
import { executeTurn, startTurn } from "@agent-harness/sessions/services/SessionTurns";
import { generate } from "@agent-harness/sessions/services/SessionGeneration";
import { updateSession } from "@agent-harness/sessions/services/Sessions";
import { ann, answer, delegateAgent, ScriptedGenerator, subAgentWorld } from "./SubAgentSupport";

const flash = "deepseek:deepseek-flash";
const client = defaultClient();
const validationClient = new Proxy(client, {
  get(target, property, receiver) {
    if (property !== "resolve") return Reflect.get(target, property, receiver);
    return async (address: string) => {
      if (address !== "test:non-reasoning" && address !== "test:mandatory") return target.resolve(address);
      const resolved = await target.resolve(flash);
      if (isAiCallError(resolved)) return resolved;
      return { ...resolved, capabilities: { ...resolved.capabilities, input: { ...resolved.capabilities.input,
        reasoning: { ...resolved.capabilities.input.reasoning,
          mandatory: address === "test:mandatory",
          supportedEfforts: new Set<AiReasoningEffort>(address === "test:mandatory" ? ["off", "high"] : []),
        },
      } } };
    };
  },
});
const base = { parentModel: flash, parentReasoning: "low", inherit: true, defaultModel: flash };

test.each([
  ["explicit on inherited model", undefined, "high", "high"],
  ["explicit on switched model", "deepseek:deepseek-v4-pro", "medium", "medium"],
  ["omitted on inherited model", undefined, undefined, "low"],
  ["omitted on explicitly same model", flash, undefined, "low"],
  ["omitted on switched model", "deepseek:deepseek-v4-pro", undefined, null],
] as const)("child reasoning: %s", async (_name, model, reasoning, expected) => {
  const selected = await childReasoningSelection({ ...base, model, reasoning }, client);
  expect(selected.reasoning).toBe(expected);
  expect(selected.generation?.text?.reasoning).toBe(expected ?? undefined);
});

test("a harness override clears inherited model and reasoning", async () => {
  const selected = await childReasoningSelection({ ...base, inherit: false }, client);
  expect(selected).toEqual({ model: null, reasoning: null, generation: undefined });
});

test("native reasoning is validated against the inherited harness model without a catalogue lookup", async () => {
  const selected = await childReasoningSelection({
    ...base, parentModel: "native", reasoning: "high",
    validateNative: async (model, effort) => model === "native" && effort === "high" ? null : "invalid selection",
  }, { resolve: async () => { throw new Error("unexpected catalogue lookup"); } });
  expect(selected.generation?.text).toMatchObject({ model: "native", reasoning: "high" });
});

test("Flash keeps the local medium selection and adapts it to native high", async () => {
  const selected = await childReasoningSelection({ ...base, reasoning: "medium" }, client);
  const resolved = await client.resolve(flash);
  if (isAiCallError(resolved)) throw new Error(resolved.message);
  if (selected.reasoning !== "medium") throw new Error("local medium selection was not retained");
  const checked = checkChat(resolved.capabilities, { messages: [], reasoning: { effort: selected.reasoning } });
  if (isAiCallError(checked)) throw new Error(checked.message);
  expect(checked.request.reasoning?.effort).toBe("high");
});

test.each([
  ["unknown effort", flash, "warp", AiErrorCode.InvalidInput],
  ["empty effort", flash, "", AiErrorCode.InvalidInput],
  ["null effort", flash, null, AiErrorCode.InvalidInput],
  ["non-reasoning model", "test:non-reasoning", "high", AiErrorCode.UnsupportedSetting],
  ["mandatory reasoning cannot be disabled", "test:mandatory", "off", AiErrorCode.UnsupportedSetting],
  ["unresolved model", "missing:no-model", "medium", null],
] as const)("%s is refused before a child or task folder is created", async (_name, model, reasoning, code) => {
  const world = await subAgentWorld([], () => []);
  let opened = 0;
  const runner = new SessionDelegateRunner({ ...world.env, client: validationClient, openUnit: () => { opened++; return world.uow; } }, { startTurn, executeTurn }, world.session.id, null);
  const input = {
    delegate: { name: "researcher", description: "Finds.", agent: delegateAgent("researcher", new ScriptedGenerator(answer("done"))) },
    task: "find", callId: "call", caller: ann, approver: null, signal: undefined, instructions: undefined,
    taskFolder: "must-not-be-created", model, reasoning, budget: {},
  } as Parameters<IAiDelegateRunner["run"]>[0];
  const error = await runner.run(input).then(() => null, (error: unknown) => error);
  expect(error).toBeInstanceOf(AiDelegateRefused);
  if (code !== null) expect((error as AiDelegateRefused).code).toBe(code);
  expect(opened).toBe(0);
  expect(await world.uow.sessions.childrenOf(world.session.id)).toHaveLength(0);
  await world.uow.commit();
});

test.each([
  ["omitted reasoning after a model switch", "deepseek:deepseek-v4-pro", undefined, "deepseek:deepseek-v4-pro", undefined],
] as const)("%s survives a later child turn through persisted labels", async (_name, model, reasoning, expectedModel, expectedReasoning) => {
  const world = await subAgentWorld([answer("continued")], () => []);
  await world.uow.sessions.save({ ...world.session, labels: { model: flash, reasoning: "low" } });
  await world.uow.commit();
  const runner = new SessionDelegateRunner(world.env, { startTurn, executeTurn }, world.session.id, null);
  const ran = await runner.run({
    delegate: { name: "researcher", description: "Finds.", agent: delegateAgent("researcher", new ScriptedGenerator(answer("done"))) },
    task: "find", callId: "call", caller: ann, approver: null, signal: undefined, instructions: undefined,
    model, reasoning, budget: {},
  });
  const child = (await world.uow.sessions.get(ran.childSessionId!))!;
  expect(child.labels.model).toBe(expectedModel);
  expect(child.labels.reasoning).toBe(expectedReasoning);
  const later = await generate(world.env, { caller: ann, sessionId: child.id, message: "continue" });
  const text = (later.turn.snapshot["settings"] as { generation: { text: { model: string; reasoning?: string } } }).generation.text;
  expect(text.model).toBe(expectedModel);
  expect(text.reasoning).toBe(expectedReasoning);
  await world.uow.commit();
});

test.each([
  ["explicit reasoning", undefined, "medium", flash, "medium"],
  ["explicit off", undefined, "off", flash, "off"],
  ["explicit model with default reasoning", "deepseek:deepseek-v4-pro", undefined, "deepseek:deepseek-v4-pro", undefined],
  ["inherited selection", undefined, undefined, "deepseek:deepseek-v4-pro", "high"],
] as const)("%s survives parent label changes and a later child turn", async (_name, model, reasoning, expectedModel, expectedReasoning) => {
  const world = await subAgentWorld([answer("continued")], () => []);
  await world.uow.sessions.save({ ...world.session, labels: { model: flash, reasoning: "low" } });
  await world.uow.commit();
  const runner = new SessionDelegateRunner(world.env, { startTurn, executeTurn }, world.session.id, null);
  const ran = await runner.run({
    delegate: { name: "researcher", description: "Finds.", agent: delegateAgent("researcher", new ScriptedGenerator(answer("done"))) },
    task: "find", callId: "call", caller: ann, approver: null, signal: undefined, instructions: undefined,
    name: "QA-1", model, reasoning, budget: {},
  });
  // Commit and reload through the repository; the override must be durable.
  await world.uow.commit();
  for (const labels of [
    { model: flash, reasoning: "high", team: "first" },
    { model: "deepseek:deepseek-v4-pro", reasoning: "high", team: "second" },
  ]) {
    await updateSession(world.env, { caller: ann, sessionId: world.session.id, labels });
    await world.uow.commit();
  }
  const child = (await world.uow.sessions.get(ran.childSessionId!))!;
  expect(child.labels.subagent_name).toBe("QA-1");
  expect(child.labels.team).toBe("second");
  const later = await generate(world.env, { caller: ann, sessionId: child.id, message: "continue" });
  const text = (later.turn.snapshot["settings"] as { generation: { text: { model: string; reasoning?: string } } }).generation.text;
  expect(text.model).toBe(expectedModel);
  expect(text.reasoning).toBe(expectedReasoning);
  await world.uow.commit();
});

test("explicit reasoning pins the delegate default when the parent has no model", async () => {
  const selected = await childReasoningSelection({ ...base, parentModel: null, reasoning: "off" }, client);
  expect(selected.model).toBe(flash);
  expect(selected.generation?.text?.model).toBe(flash);
});

test.each([
  ["inherited grandchild", undefined, "medium"],
  ["pinned grandchild", "off", "off"],
] as const)("%s follows its own immediate parent across ancestor updates", async (_name, reasoning, expectedReasoning) => {
  const world = await subAgentWorld([answer("continued")], () => []);
  await world.uow.sessions.save({ ...world.session, labels: { model: flash, reasoning: "low" } });
  await world.uow.commit();
  const spawn = async (parentSessionId: string, effort: AiReasoningEffort | undefined) => {
    const runner = new SessionDelegateRunner(world.env, { startTurn, executeTurn }, parentSessionId, null);
    return runner.run({
      delegate: { name: "researcher", description: "Finds.", agent: delegateAgent("researcher", new ScriptedGenerator(answer("done"))) },
      task: "find", callId: "call", caller: ann, approver: null, signal: undefined, instructions: undefined,
      reasoning: effort, budget: {},
    });
  };
  const parent = await spawn(world.session.id, "medium");
  const grandchild = await spawn(parent.childSessionId!, reasoning);
  await updateSession(world.env, { caller: ann, sessionId: world.session.id, labels: { model: "deepseek:deepseek-v4-pro", reasoning: "high" } });
  await world.uow.commit();
  const later = await generate(world.env, { caller: ann, sessionId: grandchild.childSessionId!, message: "continue" });
  const text = (later.turn.snapshot["settings"] as { generation: { text: { model: string; reasoning?: string } } }).generation.text;
  expect(text.model).toBe(flash);
  expect(text.reasoning).toBe(expectedReasoning);
  // Directly changing the child's parent demonstrates that its marker was not inherited.
  await updateSession(world.env, { caller: ann, sessionId: parent.childSessionId!, labels: { model: flash, reasoning: "low" } });
  const stored = (await world.uow.sessions.get(grandchild.childSessionId!))!;
  expect(stored.labels.reasoning).toBe(reasoning === undefined ? "low" : "off");
  await world.uow.commit();
});
