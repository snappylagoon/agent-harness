import { OperationRunStatus } from "@agent-harness/core/operations/Run";
import { expect } from "bun:test";
import { existsSync, readFileSync } from "node:fs";

import { AiRole } from "@agent-harness/core/Messages";
import { TraceKind } from "@agent-harness/plugin-trace/Builder";
import type { ITraceNode } from "@agent-harness/plugin-trace/Builder";
import { editAndRegenerate } from "@agent-harness/sessions/services/SessionEdit";
import { branchFromMessage } from "@agent-harness/sessions/services/SessionBranching";
import { regenerate } from "@agent-harness/sessions/services/SessionRegeneration";
import { FullLoopWorld, fullLoopSteps } from "./FullLoopSteps";

const steps = fullLoopSteps;

// ── the model's card and the agent's compaction ──

steps.step("the provider {string} has a context window of {int} tokens and replies of up to {int} tokens", (world: FullLoopWorld, id: string, contextTokens: number, outputTokens: number) => {
  world.cards.set(id, { contextTokens, outputTokens });
});

steps.step("the agent compacts past {int} percent of its window, keeping {int} recent turns", (world: FullLoopWorld, percent: number, turns: number) => {
  world.plan.compaction = { overRatio: percent / 100, keepRecentTurns: turns };
});

steps.step("the agent does not compact", (world: FullLoopWorld) => {
  world.plan.compaction = false;
});

steps.step("{int} events of kind {string} were emitted", (world: FullLoopWorld, count: number, kind: string) => {
  const found = world.agentEvents.filter((event) => event.kind === kind);
  expect(found, `kinds seen: ${world.agentEvents.map((event) => event.kind).join(", ")}`).toHaveLength(count);
});

// ── the trace of a compaction ──

function summaries(world: FullLoopWorld): ITraceNode[] {
  return world.nodes(TraceKind.Summary);
}

steps.step("the trace has {int} summary steps", (world: FullLoopWorld, count: number) => {
  expect(summaries(world)).toHaveLength(count);
});

steps.step("summary step {int} of the trace was written by {string}, hangs from turn {int} and covers {int} messages", (world: FullLoopWorld, number: number, address: string, turn: number, covers: number) => {
  const node = summaries(world)[number - 1]!;
  const result = node.data["result"] as { address: string; covers: string[] };
  expect(node.data["status"]).toBe(OperationRunStatus.Ok);
  expect(result.address).toBe(address);
  expect(result.covers).toHaveLength(covers);
  expect(node.parentId).toBe(world.nodes(TraceKind.Turn)[turn - 1]!.id);
});

steps.step("summary step {int} of the trace says what it cost", (world: FullLoopWorld, number: number) => {
  const node = summaries(world)[number - 1]!;
  const usage = (node.data["result"] as { usage: { inputTokens: number; outputTokens: number } }).usage;
  expect(usage.inputTokens + usage.outputTokens).toBeGreaterThan(0);
});

steps.step("summary step {int} of the trace failed", (world: FullLoopWorld, number: number) => {
  expect(summaries(world)[number - 1]!.data["status"]).toBe(OperationRunStatus.Failed);
});

// ── what the next turn is sent ──

function sentIn(world: FullLoopWorld, turn: number, request: number): number {
  const turnNode = world.nodes(TraceKind.Turn)[turn - 1]!;
  const requests = world.nodes(TraceKind.ModelRequest).filter((node) => node.turnId === turnNode.turnId);
  return Number(requests[request - 1]?.data["messages"]);
}

steps.step("the trace's turn {int} model request {int} was sent fewer than {int} messages", (world: FullLoopWorld, turn: number, request: number, count: number) => {
  expect(sentIn(world, turn, request)).toBeLessThan(count);
});

steps.step("the trace's turn {int} model request {int} was sent at least {int} messages", (world: FullLoopWorld, turn: number, request: number, count: number) => {
  expect(sentIn(world, turn, request)).toBeGreaterThanOrEqual(count);
});

steps.step("the trace's turn {int} made {int} model requests", (world: FullLoopWorld, turn: number, count: number) => {
  const turnNode = world.nodes(TraceKind.Turn)[turn - 1]!;
  expect(world.nodes(TraceKind.ModelRequest).filter((node) => node.turnId === turnNode.turnId)).toHaveLength(count);
});

// ── branching ──

async function turnIdOf(world: FullLoopWorld, number: number): Promise<string> {
  const session = await world.sessionEnv.uow.sessions.get(world.sessionId!);
  const turns = await world.sessionEnv.uow.turns.onTimeline(session!.activeTimelineId!);
  await world.sessionEnv.uow.commit();
  return turns[number - 1]!.id;
}

steps.step("I regenerate turn {int} of the session", async (world: FullLoopWorld, number: number) => {
  const done = await regenerate(world.sessionEnv, { caller: world.caller, sessionId: world.sessionId!, turnId: await turnIdOf(world, number) });
  await world.sessionEnv.uow.commit();
  expect(done.turn).toBeDefined();
});

steps.step("I edit turn {int} of the session to {string}", async (world: FullLoopWorld, number: number, message: string) => {
  const done = await editAndRegenerate(world.sessionEnv, { caller: world.caller, sessionId: world.sessionId!, turnId: await turnIdOf(world, number), message });
  await world.sessionEnv.uow.commit();
  expect(done.turn).toBeDefined();
});

steps.step("I branch the session from the answer of turn {int} and go on in the new session", async (world: FullLoopWorld, number: number) => {
  const turnId = await turnIdOf(world, number);
  const messages = await world.sessionEnv.uow.messages.ofTurns([turnId]);
  const answer = messages.filter((stored) => stored.message.role === AiRole.ASSISTANT).pop()!;
  const branched = await branchFromMessage(world.sessionEnv, { caller: world.caller, sessionId: world.sessionId!, messageId: answer.id });
  await world.sessionEnv.uow.commit();
  world.sessionId = branched.session.id;
});

// ── what a CLI is told ──

function promptOf(world: FullLoopWorld): string {
  const file = world.path("cli-prompt.txt");
  expect(existsSync(file), "the stub CLI did not run").toBe(true);
  return readFileSync(file, "utf8");
}

steps.step("the prompt the CLI was given contains {string}", (world: FullLoopWorld, text: string) => {
  expect(promptOf(world)).toContain(text);
});

steps.step("the prompt the CLI was given does not contain {string}", (world: FullLoopWorld, text: string) => {
  expect(promptOf(world)).not.toContain(text);
});
