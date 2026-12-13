import { expect } from "bun:test";

import { AiRole, aiMessageFromText } from "@agent-harness/core/Messages";
import type { AiMessage } from "@agent-harness/core/Messages";
import { SessionError } from "@agent-harness/sessions/Errors";
import {
  SessionTurnState,
  TurnEdgeKind,
  VectorOwnerKind,
  edgeOwnerId,
  newSessionTimeline,
  sessionMessageOf,
  turnEdgesOf,
} from "@agent-harness/sessions/records/index";
import type { SessionTimeline } from "@agent-harness/sessions/records/index";
import { branchFromMessage } from "@agent-harness/sessions/services/SessionBranching";
import type { BranchFromMessageOutput } from "@agent-harness/sessions/services/SessionBranching";
import { deleteSession } from "@agent-harness/sessions/services/Sessions";
import { withSessionEmbedding } from "@agent-harness/sessions/services/Support";
import { seedTurn } from "../../../db/support";
import { StepRegistry } from "../../Gherkin";
import type { SearchAuditWorld } from "./SearchAuditSteps";

export const branchSteps = new StepRegistry<SearchAuditWorld>();
const steps = branchSteps;

type Branched = { result: BranchFromMessageOutput | null; error: SessionError | null };

const outcomes = new WeakMap<SearchAuditWorld, Branched>();

function outcomeOf(world: SearchAuditWorld): Branched {
  const found = outcomes.get(world);
  if (found === undefined) {
    throw new Error("nothing was branched: add a 'branches' step first");
  }
  return found;
}

// ── what the store holds ───────────────────────────────────────────────────────

type Shape = { readonly role: AiRole; readonly text: string; readonly tool?: boolean };

/** A turn of `name` on `timeline` with the messages `shapes`, ids `<turn>-m<index>`, its edges written the way the journal does. */
async function writeShaped(
  world: SearchAuditWorld,
  name: string,
  position: number,
  state: SessionTurnState,
  shapes: readonly Shape[],
  timeline: SessionTimeline,
): Promise<void> {
  const seeded = world.seeded(name);
  const turn = await seedTurn(world.uow, seeded.session, timeline, position, {
    tenant: seeded.session.tenant,
    state,
    startedAt: new Date("2026-03-01T10:00:00Z"),
  });
  if (timeline.id === seeded.timeline.id) {
    seeded.turns.set(position, turn);
  }
  for (const [index, shape] of shapes.entries()) {
    const id = `${turn.id}-m${index}`;
    const base = aiMessageFromText(shape.role === AiRole.TOOL ? AiRole.USER : shape.role, shape.text, { id });
    let message: AiMessage = base;
    if (shape.tool === true && shape.role === AiRole.ASSISTANT) {
      message = { ...base, content: [...base.content, { kind: "tool_use", toolUseId: `use-${id}`, name: "current_time", input: {} }] } as AiMessage;
    } else if (shape.tool === true) {
      message = { ...base, role: AiRole.TOOL, content: [{ kind: "tool_result", toolUseId: `use-${turn.id}-m${index - 1}`, output: shape.text, isError: false }] } as AiMessage;
    }
    await world.uow.messages.append(sessionMessageOf(turn.id, index, message));
  }
  if (state === SessionTurnState.FinalAnswer) {
    const edges = turnEdgesOf(
      { turnId: turn.id, sessionId: seeded.session.id, tenant: seeded.session.tenant },
      { role: AiRole.USER.value, messageId: `${turn.id}-m0` },
      { role: AiRole.ASSISTANT.value, messageId: `${turn.id}-m${shapes.length - 1}` },
    );
    for (const edge of edges) {
      await world.uow.edges.add(edge);
    }
  }
  await world.uow.commit();
}

steps.step(
  "a turn {int} of {string} asks {string}, calls a tool and is answered {string}",
  async (world: SearchAuditWorld, position: number, name: string, ask: string, answer: string) => {
    await writeShaped(
      world,
      name,
      position,
      SessionTurnState.FinalAnswer,
      [
        { role: AiRole.USER, text: ask },
        { role: AiRole.ASSISTANT, text: "let me look", tool: true },
        { role: AiRole.TOOL, text: "noon", tool: true },
        { role: AiRole.ASSISTANT, text: answer },
      ],
      world.seeded(name).timeline,
    );
  },
);

steps.step(
  "a turn {int} of {string} is still running: it asks {string} and has said {string} so far",
  async (world: SearchAuditWorld, position: number, name: string, ask: string, said: string) => {
    await writeShaped(
      world,
      name,
      position,
      SessionTurnState.Running,
      [
        { role: AiRole.USER, text: ask },
        { role: AiRole.ASSISTANT, text: said },
      ],
      world.seeded(name).timeline,
    );
  },
);

steps.step(
  "the session {string} has a second timeline, the active one, that shares turn {int} and goes on with a turn {int} asking {string} and answered {string}",
  async (world: SearchAuditWorld, name: string, shared: number, position: number, ask: string, answer: string) => {
    const seeded = world.seeded(name);
    const other = newSessionTimeline({ sessionId: seeded.session.id, parentTimelineId: seeded.timeline.id });
    await world.uow.timelines.add(other);
    await world.uow.timelines.copyMembership(seeded.timeline.id, other.id, { throughDepth: shared });
    seeded.other = other;
    await writeShaped(
      world,
      name,
      position,
      SessionTurnState.FinalAnswer,
      [
        { role: AiRole.USER, text: ask },
        { role: AiRole.ASSISTANT, text: answer },
      ],
      other,
    );
    seeded.session.activeTimelineId = other.id;
    await world.uow.sessions.save(seeded.session);
    await world.uow.commit();
  },
);

// ── the operation ──────────────────────────────────────────────────────────────

async function attempt(world: SearchAuditWorld, person: string, sessionId: string, messageId: string, as: string, timelineId?: string): Promise<void> {
  const outcome: Branched = { result: null, error: null };
  outcomes.set(world, outcome);
  try {
    // the host's environment, with its embedding when the scenario gave one: the copies are queued for it
    outcome.result = await branchFromMessage(withSessionEmbedding(world.env, world.embedding), {
      caller: world.caller(person),
      sessionId,
      messageId,
      ...(timelineId === undefined ? {} : { timelineId }),
    });
    await world.uow.commit();
    world.names.set(as, outcome.result.session.id);
  } catch (error) {
    await world.uow.rollback();
    if (!(error instanceof SessionError)) {
      throw error;
    }
    outcome.error = error;
  }
}

async function lastMessageOf(world: SearchAuditWorld, name: string, position: number): Promise<string> {
  const messages = await world.uow.messages.ofTurns([world.turnOf(name, position).id]);
  return messages[messages.length - 1]!.id;
}

steps.step(
  "{string} branches {string} from message {string} of turn {int} as {string}",
  async (world: SearchAuditWorld, person: string, name: string, index: string, position: number, as: string) => {
    const id = index === "missing" ? "no-such-message" : `${world.turnOf(name, position).id}-m${index}`;
    await attempt(world, person, world.seeded(name).session.id, id, as);
  },
);

steps.step(
  "{string} branches {string} from the final answer of turn {int} as {string}",
  async (world: SearchAuditWorld, person: string, name: string, position: number, as: string) => {
    await attempt(world, person, world.seeded(name).session.id, await lastMessageOf(world, name, position), as);
  },
);

steps.step(
  "{string} branches {string} from the final answer of turn {int} on its first timeline as {string}",
  async (world: SearchAuditWorld, person: string, name: string, position: number, as: string) => {
    const seeded = world.seeded(name);
    await attempt(world, person, seeded.session.id, await lastMessageOf(world, name, position), as, seeded.timeline.id);
  },
);

steps.step("{string} branches a session that does not exist as {string}", async (world: SearchAuditWorld, person: string, as: string) => {
  await attempt(world, person, "no-such-session", "no-such-message", as);
});

// ── what it did ────────────────────────────────────────────────────────────────

steps.step("the branch is refused with {string}", (world: SearchAuditWorld, code: string) => {
  const { error, result } = outcomeOf(world);
  expect(result, "a branch was made").toBeNull();
  expect(error?.code).toBe(code);
});

steps.step("{string} holds {int} turns on its own root timeline", async (world: SearchAuditWorld, name: string, count: number) => {
  const id = world.names.get(name)!;
  const session = (await world.uow.sessions.get(id))!;
  const timelines = await world.uow.timelines.ofSession(id);
  expect(timelines).toHaveLength(1);
  expect(timelines[0]!.branchReason).toBe("root");
  expect(timelines[0]!.parentTimelineId).toBeNull();
  expect(session.activeTimelineId).toBe(timelines[0]!.id);
  const turns = await world.uow.turns.onTimeline(timelines[0]!.id);
  expect(turns).toHaveLength(count);
});

steps.step("{string} is owned by {string} and forked from turn {int} of {string}", async (world: SearchAuditWorld, name: string, owner: string, position: number, source: string) => {
  const session = (await world.uow.sessions.get(world.names.get(name)!))!;
  expect(session.ownerId).toBe(owner);
  expect(session.forkedFromSessionId).toBe(world.seeded(source).session.id);
  expect(session.forkedFromTurnId).toBe(world.turnOf(source, position).id);
});

steps.step("the turns of {string} are copies, with their messages, of turns {int} to {int} of {string}", async (world: SearchAuditWorld, name: string, from: number, to: number, source: string) => {
  const id = world.names.get(name)!;
  const root = (await world.uow.timelines.ofSession(id))[0]!;
  const turns = await world.uow.turns.onTimeline(root.id);
  const originals = [];
  for (let position = from; position <= to; position += 1) {
    originals.push(world.turnOf(source, position));
  }
  expect(turns.map((turn) => turn.originTurnId)).toEqual(originals.map((turn) => turn.id));
  expect(turns.every((turn) => turn.sessionId === id && turn.originTimelineId === root.id)).toBe(true);
  for (const [index, turn] of turns.entries()) {
    const copied = await world.uow.messages.ofTurns([turn.id]);
    const original = await world.uow.messages.ofTurns([originals[index]!.id]);
    expect(copied.map((stored) => stored.id)).toEqual(original.map((stored) => stored.id));
  }
});

steps.step("the session {string} still has {int} timelines and its longest holds {int} turns", async (world: SearchAuditWorld, name: string, timelines: number, turns: number) => {
  const seeded = world.seeded(name);
  const all = await world.uow.timelines.ofSession(seeded.session.id);
  expect(all).toHaveLength(timelines);
  const held = await Promise.all(all.map(async (timeline) => (await world.uow.turns.onTimeline(timeline.id)).length));
  expect(Math.max(...held)).toBe(turns);
  expect((await world.uow.sessions.get(seeded.session.id))!.activeTimelineId).toBe((seeded.other ?? seeded.timeline).id);
});

steps.step("each turn of {string} has the edges {string}", async (world: SearchAuditWorld, name: string, expected: string) => {
  const root = (await world.uow.timelines.ofSession(world.names.get(name)!))[0]!;
  for (const turn of await world.uow.turns.onTimeline(root.id)) {
    const edges = await world.uow.edges.ofTurn(turn.id);
    expect(edges.map((edge) => edge.edge).join(", ")).toBe(expected);
  }
});

steps.step("each edge of {string} is queued for embedding with {string}", async (world: SearchAuditWorld, name: string, model: string) => {
  const root = (await world.uow.timelines.ofSession(world.names.get(name)!))[0]!;
  for (const turn of await world.uow.turns.onTimeline(root.id)) {
    for (const edge of [TurnEdgeKind.First, TurnEdgeKind.Last]) {
      const job = await world.uow.embeddingJobs.get(VectorOwnerKind.Edge, edgeOwnerId(turn.id, edge));
      expect(job?.model, `no job for the ${edge} edge of ${turn.id}`).toBe(model);
    }
  }
});

steps.step("{string} deletes the session {string}", async (world: SearchAuditWorld, person: string, name: string) => {
  await deleteSession(world.env, { caller: world.caller(person), sessionId: world.seeded(name).session.id });
  await world.uow.commit();
});

steps.step("the session {string} is gone and {string} keeps its {int} turns and their messages, with no pointer back", async (world: SearchAuditWorld, gone: string, kept: string, count: number) => {
  expect(await world.uow.sessions.get(world.seeded(gone).session.id)).toBeNull();
  const id = world.names.get(kept)!;
  const session = (await world.uow.sessions.get(id))!;
  expect(session.forkedFromSessionId).toBeNull();
  const root = (await world.uow.timelines.ofSession(id))[0]!;
  const turns = await world.uow.turns.onTimeline(root.id);
  expect(turns).toHaveLength(count);
  expect((await world.uow.messages.ofTurns(turns.map((turn) => turn.id))).length).toBe(count * 2);
});
