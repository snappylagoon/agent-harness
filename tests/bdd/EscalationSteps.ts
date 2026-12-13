import { expect } from "bun:test";

import { AiAgent } from "@agent-harness/agent/Agent";
import type { AiDelegate } from "@agent-harness/agent/Delegates";
import type { Session } from "@agent-harness/sessions/records/index";
import { type GenerateOutput, generate } from "@agent-harness/sessions/services/SessionGeneration";
import { type PendingApproval, answerApproval, listPendingApprovals } from "@agent-harness/sessions/services/SessionApprovals";
import { ScriptedGenerator, answer, toolCall } from "../agent/EngineSupport";
import { noteTool } from "../sessions/SubAgentSupport";
import { LEAD_OWNER, type SessionStore } from "./SessionStore";
import { steps } from "./Steps";
import { World } from "./World";

// ── approvals that move up the chain of sessions ─────────────────────────────────────────────────────────────────────────
//
// The lead is built here, not by `World.buildAgent`: a chain of sub-agents (lead -> forwarder -> writer) needs delegates
// inside delegates, and the lead has no approver of its own, so an ask has nobody to go to but the origin session.

/** One agent of the chain, by name: what it does when it runs. */
type Node = {
  readonly name: string;
  /** The sub-agent it calls (and then answers), or null when it writes. */
  handsTo: string | null;
  /** The note it saves, when it writes. */
  note: string;
  /** An approver of its own: asked instead of the origin session; null has none. */
  approves: boolean | null;
  background: boolean;
};

export class EscalationSetup {
  /** The sub-agent the lead calls. */
  leadCalls: string | null = null;

  readonly nodes = new Map<string, Node>();

  /** The lead's turn while it runs, when the step did not wait for it. */
  running: Promise<GenerateOutput> | null = null;
}

function setupOf(world: World): EscalationSetup {
  world.escalation ??= new EscalationSetup();
  return world.escalation;
}

function storeOf(world: World): SessionStore {
  if (world.sessionStore === null) {
    throw new Error("no session store: add 'Given a session store'");
  }
  return world.sessionStore;
}

function nodeOf(world: World, name: string): Node {
  const nodes = setupOf(world).nodes;
  let found = nodes.get(name);
  if (found === undefined) {
    found = { name, handsTo: null, note: "a note", approves: null, background: false };
    nodes.set(name, found);
  }
  return found;
}

/** The agent of a node, with its delegates built the same way. */
function delegateOf(world: World, name: string): AiDelegate {
  const node = nodeOf(world, name);
  const script =
    node.handsTo !== null
      ? new ScriptedGenerator(toolCall(node.handsTo, { input: { task: `carry on, ${node.handsTo}` } }), answer(`${name} is done`))
      : new ScriptedGenerator(toolCall("save_note", { input: { text: node.note } }), answer("saved"));
  const approver =
    node.approves === null
      ? {}
      : {
          approver: async (ask: { context?: { tool?: string; input?: unknown } }): Promise<boolean> => {
            const context = ask.context ?? {};
            world.asked.push({ tool: String(context.tool ?? ""), input: context.input });
            return node.approves === true;
          },
        };
  return {
    name,
    description: `${name} does its part of the work.`,
    agent: new AiAgent(name, {
      model: "test:m",
      client: script,
      ...(node.handsTo !== null ? { delegates: [delegateOf(world, node.handsTo)] } : { tools: [noteTool(world.saved)] }),
      ...approver,
    }),
    ...(node.background ? { background: true } : {}),
  };
}

function leadOf(world: World): AiAgent {
  const setup = setupOf(world);
  if (setup.leadCalls === null) {
    throw new Error("the lead calls no sub-agent: add 'Given a lead that calls the sub-agent ...'");
  }
  // a third answer, for the turn a background sub-agent's end may start
  const script = new ScriptedGenerator(toolCall(setup.leadCalls, { input: { task: "do your part" } }), answer("done"), answer("noted"));
  return new AiAgent("lead", { model: "test:m", client: script, delegates: [delegateOf(world, setup.leadCalls)] });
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

/** The session a named agent ran in: the lead's session and everything below it are searched. */
async function sessionOf(world: World, name: string): Promise<Session> {
  const store = storeOf(world);
  const queue: string[] = [store.session.id];
  while (queue.length > 0) {
    const kids = await store.made.uow.sessions.childrenOf(queue.shift()!);
    await store.made.uow.commit();
    for (const kid of kids) {
      if (kid.agentRef === name) {
        return kid;
      }
      queue.push(kid.id);
    }
  }
  throw new Error(`no session of the sub-agent '${name}' (yet)`);
}

async function pendingAt(world: World, sessionId: string): Promise<readonly PendingApproval[]> {
  const store = storeOf(world);
  const found = await listPendingApprovals(store.env(), { caller: LEAD_OWNER, sessionId });
  await store.made.uow.commit();
  return found;
}

/** The one ask waiting at the origin session. */
async function originAsk(world: World): Promise<PendingApproval> {
  const store = storeOf(world);
  let seen: readonly PendingApproval[] = [];
  await eventually(async () => {
    seen = await pendingAt(world, store.session.id);
    return seen.length > 0;
  }, "an approval to wait at the origin session");
  expect(seen).toHaveLength(1);
  return seen[0]!;
}

async function answerAtOrigin(world: World, approved: boolean, reason: string): Promise<void> {
  const store = storeOf(world);
  const ask = await originAsk(world);
  await answerApproval(store.env(), { caller: LEAD_OWNER, sessionId: store.session.id, askId: ask.askId, approved, reason });
}

// ── setting up the chain ─────────────────────────────────────────────────────────────────────────────────────────────

steps.step("a lead that calls the sub-agent {string}", (world: World, name: string) => {
  setupOf(world).leadCalls = name;
  nodeOf(world, name);
});

steps.step("the sub-agent {string} hands its work on to the sub-agent {string}", (world: World, name: string, next: string) => {
  nodeOf(world, name).handsTo = next;
  nodeOf(world, next);
});

steps.step("the sub-agent {string} saves the note {string}", (world: World, name: string, text: string) => {
  nodeOf(world, name).note = text;
});

steps.step("the sub-agent {string} has an approver of its own that approves", (world: World, name: string) => {
  nodeOf(world, name).approves = true;
});

steps.step("the sub-agent {string} runs in the background", (world: World, name: string) => {
  nodeOf(world, name).background = true;
});

// ── asking, without waiting for the answer ───────────────────────────────────────────────────────────────────────────

steps.step("I ask the lead in its session {string} without waiting for the answer", (world: World, prompt: string) => {
  const store = storeOf(world);
  world.agent = leadOf(world);
  setupOf(world).running = (async (): Promise<GenerateOutput> => {
    return await generate(store.env(world.agent!), { caller: LEAD_OWNER, sessionId: store.session.id, message: prompt });
  })();
});

steps.step("the lead finishes", async (world: World) => {
  const store = storeOf(world);
  const running = setupOf(world).running;
  if (running === null) {
    throw new Error("the lead was not asked: add 'I ask the lead in its session ... without waiting for the answer'");
  }
  const out = await running;
  await store.made.uow.commit();
  store.leadTurnId = out.turn.id;
  world.responses.push(out.response);
});

// ── the person at the origin session ─────────────────────────────────────────────────────────────────────────────────

steps.step("the origin session approves it", async (world: World) => {
  await answerAtOrigin(world, true, "yes");
});

steps.step("the origin session refuses it", async (world: World) => {
  await answerAtOrigin(world, false, "not that");
});

steps.step("the session of {string} approves it", async (world: World, name: string) => {
  const store = storeOf(world);
  const session = await sessionOf(world, name);
  const ask = await originAsk(world);
  await answerApproval(store.env(), { caller: LEAD_OWNER, sessionId: session.id, askId: ask.askId, approved: true });
});

// ── what is pending, and where ───────────────────────────────────────────────────────────────────────────────────────

steps.step("an approval for {string} waits at the origin session", async (world: World, tool: string) => {
  const ask = await originAsk(world);
  expect(ask.tool).toBe(tool);
  expect(ask.rootSessionId).toBe(storeOf(world).session.id);
});

steps.step("that approval was raised by the session of {string}", async (world: World, name: string) => {
  const ask = await originAsk(world);
  expect(ask.raisedSessionId).toBe((await sessionOf(world, name)).id);
});

steps.step("its path runs from the origin session through {string}", async (world: World, names: string) => {
  const ask = await originAsk(world);
  const ids: string[] = [storeOf(world).session.id];
  for (const name of names.split(",").map((one) => one.trim())) {
    ids.push((await sessionOf(world, name)).id);
  }
  expect(ask.path).toEqual(ids);
});

steps.step("the session of {string} lists the same approval", async (world: World, name: string) => {
  const ask = await originAsk(world);
  const session = await sessionOf(world, name);
  const seen = await pendingAt(world, session.id);
  expect(seen.map((one) => one.id)).toEqual([ask.id]);
});

steps.step("no approval waits at the origin session", async (world: World) => {
  expect(await pendingAt(world, storeOf(world).session.id)).toEqual([]);
});

steps.step("no approval was stored", async (world: World) => {
  const store = storeOf(world);
  const stored = await store.made.uow.approvalAsks.ofRoot(store.session.id);
  await store.made.uow.commit();
  expect(stored).toEqual([]);
});

steps.step("the stored approval was answered by the origin session's person", async (world: World) => {
  const store = storeOf(world);
  const stored = await store.made.uow.approvalAsks.ofRoot(store.session.id);
  await store.made.uow.commit();
  expect(stored).toHaveLength(1);
  expect(stored[0]).toMatchObject({ state: "answered", answeredBy: LEAD_OWNER.id });
});

steps.step("the sub-agent session of {string} ended its turn as {string}", async (world: World, name: string, state: string) => {
  const store = storeOf(world);
  const turnState = async (): Promise<string | undefined> => {
    const session = await sessionOf(world, name);
    const turns = await store.made.uow.turns.onTimeline(session.activeTimelineId as string);
    await store.made.uow.commit();
    return turns[0]?.state;
  };
  await eventually(async () => (await turnState()) === state, `the turn of ${name} to be ${state}`);
  expect<string | undefined>(await turnState()).toBe(state);
});
