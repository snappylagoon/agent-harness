import { expect, test } from "bun:test";
import type { AiAgentResponse } from "@agent-harness/agent/Response";
import { SubAgentExecution, SubAgentExecutionMetadata, SubAgentExecutionSource, SubAgentSelectionSource, fromWire, toWire } from "@agent-harness/protocol";
import { recordSubAgentResult, subAgentExecutionOf, subAgentRequestMetadata } from "@agent-harness/sessions/SubAgentExecution";
import { newSessionTurn } from "@agent-harness/sessions/records";
import { SessionDelegateRunner, listSubAgents } from "@agent-harness/sessions/services/SessionSubAgents";
import { executeTurn, startTurn } from "@agent-harness/sessions/services/SessionTurns";
import { ScriptedGenerator, ann, answer, delegateAgent, subAgentWorld } from "./SubAgentSupport";

const turn = () => newSessionTurn({ sessionId: "child", originTimelineId: "timeline", depth: 0 });

test.each([
  { name: "explicit off", model: "deepseek:deepseek-flash", reasoning: "off", inheritedModel: null, inheritedReasoning: null, modelSource: SubAgentSelectionSource.Override, reasoningSource: SubAgentSelectionSource.Override },
  { name: "inherited", inheritedModel: "test:parent", inheritedReasoning: "medium", modelSource: SubAgentSelectionSource.Inherited, reasoningSource: SubAgentSelectionSource.Inherited },
  { name: "default after model switch", model: "deepseek:deepseek-v4-pro", inheritedModel: null, inheritedReasoning: null, modelSource: SubAgentSelectionSource.Override, reasoningSource: SubAgentSelectionSource.Default },
])("launch provenance: $name", (input) => {
  const child = turn();
  child.metadata = subAgentRequestMetadata(input);
  expect(subAgentExecutionOf(child)).toMatchObject({
    requested: { model: input.model ?? null, reasoning: input.reasoning ?? null },
    modelSource: input.modelSource, reasoningSource: input.reasoningSource,
    effective: { model: null, reasoning: null, source: SubAgentExecutionSource.Unknown },
  });
});

test.each([undefined, "not json", "{}"])("legacy or invalid metadata %s does not invent provenance", (stored) => {
  const child = turn();
  if (stored !== undefined) child.metadata[SubAgentExecutionMetadata.Request] = stored;
  child.model = "test:resolved";
  child.snapshot = { settings: { generation: { text: { reasoning: "high" } } } };
  expect(subAgentExecutionOf(child)).toMatchObject({
    requested: { model: null, reasoning: null }, modelSource: SubAgentSelectionSource.Unknown,
    effective: { model: "test:resolved", reasoning: "high", source: SubAgentExecutionSource.ResolvedSettings },
  });
});

test("result context survives string-metadata serialization and stays separate from the request", () => {
  const child = turn();
  child.metadata = { delegate: "child", ...subAgentRequestMetadata({ reasoning: "high", inheritedModel: null, inheritedReasoning: null }) };
  recordSubAgentResult(child, { context: { settings: { modelId: "test:default", reasoning: "low" } } } as AiAgentResponse);
  child.metadata = JSON.parse(JSON.stringify(child.metadata));
  const details = subAgentExecutionOf(child);
  expect(details).toMatchObject({ requested: { reasoning: "high" }, effective: { model: "test:default", reasoning: "low", source: SubAgentExecutionSource.ResultContext } });
  expect(child.metadata.delegate).toBe("child");
  const wire = SubAgentExecution.parse(toWire(SubAgentExecution, details));
  expect(wire.reasoning_source).toBe(SubAgentSelectionSource.Override);
  expect(fromWire(SubAgentExecution, wire)).toEqual(details);
});

test("a newer pending turn keeps launch provenance without borrowing the earlier result", () => {
  const launch = turn();
  launch.metadata = subAgentRequestMetadata({ model: "deepseek:deepseek-v4-pro", inheritedModel: null, inheritedReasoning: null });
  recordSubAgentResult(launch, { context: { settings: { modelId: "deepseek:deepseek-v4-pro", reasoning: "medium" } } } as AiAgentResponse);
  expect(subAgentExecutionOf(turn(), launch)).toMatchObject({ requested: { model: "deepseek:deepseek-v4-pro" }, effective: { model: null, reasoning: null, source: SubAgentExecutionSource.Unknown } });
});

test("a refused request has no result-context evidence", () => {
  const child = turn();
  recordSubAgentResult(child, { context: null } as AiAgentResponse);
  expect(child.metadata[SubAgentExecutionMetadata.Result]).toBeUndefined();
});

test.each([
  { name: "explicit pair", model: "deepseek:deepseek-flash", reasoning: "off", parent: {} as Record<string, string>, modelSource: SubAgentSelectionSource.Override, reasoningSource: SubAgentSelectionSource.Override },
  { name: "inherited pair", parent: { model: "deepseek:deepseek-flash", reasoning: "medium" }, modelSource: SubAgentSelectionSource.Inherited, reasoningSource: SubAgentSelectionSource.Inherited },
  { name: "model switch", model: "deepseek:deepseek-v4-pro", parent: { model: "deepseek:deepseek-flash", reasoning: "medium" }, modelSource: SubAgentSelectionSource.Override, reasoningSource: SubAgentSelectionSource.Default },
  { name: "reasoning only", reasoning: "high", parent: { model: "deepseek:deepseek-flash", reasoning: "medium" }, modelSource: SubAgentSelectionSource.Inherited, reasoningSource: SubAgentSelectionSource.Override },
  { name: "delegate default model", reasoning: "off", parent: {} as Record<string, string>, modelSource: SubAgentSelectionSource.Default, reasoningSource: SubAgentSelectionSource.Override },
] as const)("runner provenance survives reload: $name", async (selection) => {
  const world = await subAgentWorld([], () => []);
  await world.uow.sessions.save({ ...world.session, labels: selection.parent });
  await world.uow.commit();
  const model = "model" in selection ? selection.model : undefined;
  const reasoning = "reasoning" in selection ? selection.reasoning : undefined;
  const runner = new SessionDelegateRunner(world.env, { startTurn, executeTurn }, world.session.id, null);
  const result = await runner.run({
    delegate: { name: "researcher", description: "Finds", agent: delegateAgent("researcher", new ScriptedGenerator(answer("found")), { model: "deepseek:deepseek-flash" }) },
    task: "find", callId: "call", caller: ann, approver: null, signal: undefined, instructions: undefined, budget: {},
    model, reasoning,
  });
  await world.uow.commit();
  const children = await listSubAgents(world.env, { caller: ann, sessionId: world.session.id });
  expect(children.find((child) => child.id === result.childSessionId)?.execution).toMatchObject({
    requested: { model: model ?? null, reasoning: reasoning ?? null },
    modelSource: selection.modelSource, reasoningSource: selection.reasoningSource,
    effective: { model: model ?? ("model" in selection.parent ? selection.parent.model : "deepseek:deepseek-flash"), source: SubAgentExecutionSource.ResultContext },
  });
  await world.uow.commit();
});

test("a later child turn retains launch provenance while reporting its own effective reasoning", async () => {
  const world = await subAgentWorld([answer("continued")], () => []);
  const runner = new SessionDelegateRunner(world.env, { startTurn, executeTurn }, world.session.id, null);
  const result = await runner.run({
    delegate: { name: "researcher", description: "Finds", agent: delegateAgent("researcher", new ScriptedGenerator(answer("found"))) },
    task: "find", callId: "call", caller: ann, approver: null, signal: undefined, instructions: undefined, budget: {},
    model: "deepseek:deepseek-flash", reasoning: "off",
  });
  await world.uow.commit();
  const started = await startTurn(world.env, {
    caller: ann, sessionId: result.childSessionId!, message: "continue",
    settings: { generation: { text: { kind: "text", reasoning: "high" } } },
  });
  await world.uow.commit();
  for await (const _ of executeTurn(world.env, { turnId: started.turn.id })) { /* drain the run */ }
  await world.uow.commit();
  const children = await listSubAgents(world.env, { caller: ann, sessionId: world.session.id });
  expect(children[0]?.execution).toMatchObject({
    requested: { model: "deepseek:deepseek-flash", reasoning: "off" },
    effective: { reasoning: "high", source: SubAgentExecutionSource.ResultContext },
  });
  await world.uow.commit();
});
