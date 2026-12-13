import { expect } from "bun:test";

import { aiMessageText } from "@agent-harness/core/Messages";
import type { Session, SessionTurn } from "@agent-harness/sessions/records/index";
import { generate } from "@agent-harness/sessions/services/SessionGeneration";
import { listSubAgentSessions } from "@agent-harness/sessions/services/SessionSubAgents";
import { LEAD_OWNER, SessionStore } from "./SessionStore";
import { steps } from "./Steps";
import { World } from "./World";

// ── sub-agents that have sessions: the lead runs in a session store, so its delegates leave sessions behind ──────────────

function storeOf(world: World): SessionStore {
  if (world.sessionStore === null) {
    throw new Error("no session store: add 'Given a session store'");
  }
  return world.sessionStore;
}

/** The lead's turn the last ask ran. */
async function leadTurn(world: World): Promise<SessionTurn> {
  const store = storeOf(world);
  if (store.leadTurnId === null) {
    throw new Error("the lead has not been asked in the session");
  }
  const turn = await store.made.uow.turns.get(store.leadTurnId);
  await store.made.uow.commit();
  return turn!;
}

async function childrenOfLead(world: World): Promise<readonly Session[]> {
  const store = storeOf(world);
  const turn = await leadTurn(world);
  return await listSubAgentSessions(store.env(), { caller: LEAD_OWNER, sessionId: store.session.id, turnId: turn.id });
}

async function onlyChild(world: World, agentRef: string): Promise<Session> {
  const found = (await childrenOfLead(world)).filter((child) => child.agentRef === agentRef);
  expect(found).toHaveLength(1);
  return found[0]!;
}

async function turnsOf(world: World, child: Session): Promise<readonly SessionTurn[]> {
  const turns = await storeOf(world).made.uow.turns.onTimeline(child.activeTimelineId as string);
  await storeOf(world).made.uow.commit();
  return turns;
}

/** Slow the sub-agent's scripted model down by what the scenario asked. */
function applyDelays(world: World, store: SessionStore): void {
  for (const [name, delayMs] of store.delays) {
    const model = world.subGenerators.get(name);
    if (model === undefined) {
      throw new Error(`no scripted model for the sub-agent '${name}'`);
    }
    const wait = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, delayMs));
    const generateNow = model.generate.bind(model);
    const streamNow = model.stream.bind(model);
    model.generate = async (context) => {
      await wait();
      return await generateNow(context);
    };
    model.stream = async function* (context) {
      await wait();
      yield* streamNow(context);
    };
  }
}

async function askLead(world: World, prompt: string, stopAfterMs: number | null): Promise<void> {
  const store = storeOf(world);
  world.agent ??= world.buildAgent();
  applyDelays(world, store);
  const run = generate(store.env(world.agent), { caller: LEAD_OWNER, sessionId: store.session.id, message: prompt });
  if (stopAfterMs !== null) {
    setTimeout(() => void run.cancel("stopped by the person"), stopAfterMs);
  }
  const out = await run;
  await store.made.uow.commit();
  store.leadTurnId = out.turn.id;
  world.responses.push(out.response);
}

async function eventually(check: () => Promise<boolean>, what: string): Promise<void> {
  for (let waited = 0; waited < 5000; waited += 20) {
    if (await check()) {
      return;
    }
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  throw new Error(`timed out waiting for ${what}`);
}

steps.step("a session store", async (world: World) => {
  world.sessionStore = new SessionStore();
  await world.sessionStore.open();
});

steps.step("the sub-agent {string} takes {int} ms for each model call", (world: World, name: string, delayMs: number) => {
  storeOf(world).delays.set(name, delayMs);
});

steps.step("I ask the lead in its session {string}", async (world: World, prompt: string) => {
  await askLead(world, prompt, null);
});

steps.step("I ask the lead in its session {string} and the person stops it after {int} ms", async (world: World, prompt: string, ms: number) => {
  await askLead(world, prompt, ms);
});

steps.step("the lead's turn ended as {string}", async (world: World, state: string) => {
  expect<string>((await leadTurn(world)).state).toBe(state);
});

steps.step("the lead's turn has {int} sub-agent session(s)", async (world: World, count: number) => {
  expect(await childrenOfLead(world)).toHaveLength(count);
});

steps.step("the lead's session has {int} sub-agent session(s)", async (world: World, count: number) => {
  const store = storeOf(world);
  expect(await listSubAgentSessions(store.env(), { caller: LEAD_OWNER, sessionId: store.session.id })).toHaveLength(count);
});

steps.step("the session of {string} is a sub-agent session linked to the lead's turn", async (world: World, name: string) => {
  const store = storeOf(world);
  const child = await onlyChild(world, name);
  expect(child).toMatchObject({
    sessionType: "subagent",
    ownerId: LEAD_OWNER.id,
    parentSessionId: store.session.id,
    parentTurnId: store.leadTurnId,
  });
  expect(child.parentCallId).not.toBeNull();
  expect(await turnsOf(world, child)).toHaveLength(1);
});

steps.step("the lead's result for {string} names that session", async (world: World, name: string) => {
  const store = storeOf(world);
  const child = await onlyChild(world, name);
  const calls = await store.made.uow.toolCalls.ofTurn(store.leadTurnId!);
  await store.made.uow.commit();
  const called = calls.find((row) => row.call.name === name || row.call.name.endsWith(`___${name}`));
  expect(called).toBeDefined();
  expect(JSON.stringify(called!.call.result)).toContain(`(sub-agent session ${child.id})`);
});

steps.step("the session of {string} has its tool calls: {string}", async (world: World, name: string, names: string) => {
  const store = storeOf(world);
  const [turn] = await turnsOf(world, await onlyChild(world, name));
  const calls = await store.made.uow.toolCalls.ofTurn(turn!.id);
  await store.made.uow.commit();
  expect(calls.map((row) => row.call.name)).toEqual(names === "" ? [] : names.split(",").map((one) => one.trim()));
});

steps.step("the session of {string} holds the task {string} and the answer {string}", async (world: World, name: string, task: string, said: string) => {
  const store = storeOf(world);
  const [turn] = await turnsOf(world, await onlyChild(world, name));
  const stored = await store.made.uow.messages.ofTurns([turn!.id]);
  await store.made.uow.commit();
  const texts = stored.map((row) => aiMessageText(row.message));
  expect(texts).toContain(task);
  expect(texts).toContain(said);
});

steps.step("the session of {string} ended its turn as {string}", async (world: World, name: string, state: string) => {
  const child = await onlyChild(world, name);
  await eventually(async () => (await turnsOf(world, child))[0]?.state === state, `the turn of ${name} to be ${state}`);
  expect<string>((await turnsOf(world, child))[0]!.state).toBe(state);
});
