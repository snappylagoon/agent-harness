import { expect } from "bun:test";

import { AiCallerSchema } from "@agent-harness/core/Caller";
import type { AiCaller } from "@agent-harness/core/Caller";
import { AiRole, aiMessageFromText } from "@agent-harness/core/Messages";
import { hashEmbedding } from "@agent-harness/plugin-providers/Fake";
import { createVisibility, OwnerOnly, visibilityAllows } from "@agent-harness/sessions/Access";
import type { IAccessPolicy, Visibility } from "@agent-harness/sessions/Access";
import { SessionError } from "@agent-harness/sessions/Errors";
import { MemoryEmbeddingSchema, MemoryMatchSchema, MemoryQuerySchema } from "@agent-harness/sessions/MemoryQuery";
import type { MemoryEmbedding, MemorySearchResult } from "@agent-harness/sessions/MemoryQuery";
import {
  edgeOwnerId,
  newSessionMemory,
  newSessionTurnSummary,
  newSessionTimeline,
  newSessionType,
  newSessionTypeSettings,
  newSessionVector,
  SessionTurnState,
  sessionMessageOf,
  turnEdgesOf,
  TurnEdgeKind,
  VectorOwnerKind,
} from "@agent-harness/sessions/records/index";
import type { Session, SessionTimeline, SessionTurn } from "@agent-harness/sessions/records/index";
import type { ISessionUnitOfWork } from "@agent-harness/sessions/repositories/UnitOfWork";
import { searchSessionHistory, SessionHistoryRequestSchema, historyRequestOf } from "@agent-harness/sessions/services/SessionHistorySearch";
import type { SessionHistoryResult } from "@agent-harness/sessions/services/SessionHistorySearch";
import { searchSessionMemory } from "@agent-harness/sessions/services/SessionMemory";
import { createSessionEnv } from "@agent-harness/sessions/services/Support";
import type { SessionEnv } from "@agent-harness/sessions/services/Support";
import { fresh, seedSession, seedTurn } from "../../../db/support";
import { StepRegistry } from "../../Gherkin";

/** The embedder the host's client offers: a hashing fake of 1024 dimensions that can be told to be down. */
const EMBED_MODEL = "fake:embed";

type Seeded = {
  readonly session: Session;
  readonly timeline: SessionTimeline;
  readonly turns: Map<number, SessionTurn>;
  other: SessionTimeline | null;
};

/** The team policy of a scenario: a session is its owner's, and its team's (label `team`). */
class TeamPolicy extends OwnerOnly {
  constructor(readonly teams: Map<string, string>) {
    super();
  }

  private teamOf(caller: AiCaller): string | null {
    return this.teams.get(caller.id) ?? null;
  }

  override canView(caller: AiCaller, session: Session): boolean {
    const team = this.teamOf(caller);
    return session.ownerId === caller.id || (team !== null && session.labels["team"] === team);
  }

  override visibility(caller: AiCaller): Visibility {
    const team = this.teamOf(caller);
    return createVisibility({ ownerIds: [caller.id], ...(team === null ? {} : { labels: { team: [team] } }) });
  }
}

export class SearchQueryWorld {
  private readonly store = fresh();

  readonly uow: ISessionUnitOfWork = this.store.uow;

  readonly sessions = new Map<string, Seeded>();

  readonly names = new Map<string, string>();

  readonly teams = new Map<string, string>();

  policy: IAccessPolicy = new OwnerOnly();

  embedding: MemoryEmbedding | null = null;

  embedderDown = false;

  /** How many facts were written: each is sourced by a turn of its own, at a depth of its own. */
  facts = 0;

  history: SessionHistoryResult | null = null;

  memory: MemorySearchResult | null = null;

  error: SessionError | null = null;

  private envMade: SessionEnv | null = null;

  /** The host's session environment: this unit, the scenario's policy, and a client whose embedder is the hashing fake. */
  get env(): SessionEnv {
    const world = this;
    const client = {
      capabilities: async () => ({ input: { purposes: false }, output: { dimensions: new Set<number>() } }),
      embed: async (_address: string, inputs: string | readonly string[]) => {
        if (world.embedderDown) {
          throw new Error("the embedder is down");
        }
        const text = typeof inputs === "string" ? inputs : (inputs[0] ?? "");
        return { message: { content: [{ kind: "embedding", vector: hashEmbedding(text) }] } };
      },
    };
    this.envMade = createSessionEnv({ uow: this.uow, access: this.policy, client: client as never });
    return this.envMade;
  }

  seeded(name: string): Seeded {
    const found = this.sessions.get(name);
    if (found === undefined) {
      throw new Error(`no session ${name}: add 'Given a session "${name}" of "ann" in tenant "acme"'`);
    }
    return found;
  }

  turnOf(name: string, position: number): SessionTurn {
    const turn = this.seeded(name).turns.get(position);
    if (turn === undefined) {
      throw new Error(`session ${name} has no turn ${position}`);
    }
    return turn;
  }

  /** `$s1` in a docstring is the id of the session `s1`: how a scenario guesses an id. */
  fill(text: string): string {
    return text.replace(/\$(\w+)/g, (whole, name: string) => this.names.get(name) ?? whole);
  }

  /** A hit as a scenario writes it: `session/position/edge` (`summary` for a summary). */
  render(hit: { sessionId: string; position: number | null; edge: string | null }): string {
    const name = [...this.names].find(([, id]) => id === hit.sessionId)?.[0] ?? hit.sessionId;
    return `${name}/${hit.position}/${hit.edge ?? "summary"}`;
  }

  caller(id: string): AiCaller {
    return AiCallerSchema.parse({ id });
  }

  async dispose(): Promise<void> {
    await this.uow.rollback().catch(() => undefined);
  }
}

export const searchQuerySteps = new StepRegistry<SearchQueryWorld>();
const steps = searchQuerySteps;

// ── what the store holds ───────────────────────────────────────────────────────

steps.step("a session {string} of {string} in tenant {string}", async (world: SearchQueryWorld, name: string, owner: string, tenant: string) => {
  const { session, timeline } = await seedSession(world.uow, { ownerId: owner, tenant });
  world.sessions.set(name, { session, timeline, turns: new Map(), other: null });
  world.names.set(name, session.id);
  await world.uow.commit();
});

steps.step("the session {string} is of the type {string}", async (world: SearchQueryWorld, name: string, type: string) => {
  const one = world.seeded(name).session;
  if ((await world.uow.sessionTypes.get(type)) === null) {
    await world.uow.sessionTypes.add(newSessionType({ code: type, name: type }));
  }
  one.sessionType = type;
  await world.uow.sessions.save(one);
  await world.uow.commit();
});

steps.step("the session {string} has the label {string} set to {string}", async (world: SearchQueryWorld, name: string, key: string, value: string) => {
  const one = world.seeded(name).session;
  one.labels = { ...one.labels, [key]: value };
  await world.uow.sessions.save(one);
  await world.uow.commit();
});

export async function writeTurn(
  world: SearchQueryWorld,
  position: number,
  name: string,
  startedAt: string,
  texts: readonly string[],
): Promise<void> {
  const seeded = world.seeded(name);
  const turn = await seedTurn(world.uow, seeded.session, seeded.timeline, position, {
    tenant: seeded.session.tenant,
    state: SessionTurnState.FinalAnswer,
    startedAt: new Date(startedAt),
  });
  seeded.turns.set(position, turn);
  const ids = texts.map((_, index) => `${turn.id}-m${index}`);
  for (const [index, text] of texts.entries()) {
    const role = index === 0 ? AiRole.USER : AiRole.ASSISTANT;
    await world.uow.messages.append(sessionMessageOf(turn.id, index, aiMessageFromText(role, text, { id: ids[index] as string })));
  }
  const last = texts.length - 1;
  const edges = turnEdgesOf(
    { turnId: turn.id, sessionId: seeded.session.id, tenant: seeded.session.tenant },
    { role: AiRole.USER.value, messageId: ids[0] as string },
    { role: (last === 0 ? AiRole.USER : AiRole.ASSISTANT).value, messageId: ids[last] as string },
  );
  for (const edge of edges) {
    await world.uow.edges.add(edge);
  }
  await world.uow.commit();
}

steps.step(
  "a turn {int} of {string} started at {string} asks {string} and is answered {string}",
  async (world: SearchQueryWorld, position: number, name: string, startedAt: string, ask: string, answer: string) => {
    await writeTurn(world, position, name, startedAt, [ask, answer]);
  },
);

steps.step(
  "a turn {int} of {string} started at {string} holds only {string}",
  async (world: SearchQueryWorld, position: number, name: string, startedAt: string, only: string) => {
    await writeTurn(world, position, name, startedAt, [only]);
  },
);

steps.step("the summary of turn {int} of {string} says {string}", async (world: SearchQueryWorld, position: number, name: string, content: string) => {
  const seeded = world.seeded(name);
  await world.uow.summaries.addTurnSummary(
    newSessionTurnSummary({
      turnId: world.turnOf(name, position).id,
      timelineId: seeded.timeline.id,
      sessionId: seeded.session.id,
      tenant: seeded.session.tenant,
      content,
      producedBy: "heuristic",
    }),
  );
  await world.uow.commit();
});

steps.step(
  "the summary of turn {int} of {string} on another timeline says {string}",
  async (world: SearchQueryWorld, position: number, name: string, content: string) => {
    const seeded = world.seeded(name);
    if (seeded.other === null) {
      seeded.other = newSessionTimeline({ sessionId: seeded.session.id });
      await world.uow.timelines.add(seeded.other);
    }
    await world.uow.summaries.addTurnSummary(
      newSessionTurnSummary({
        turnId: world.turnOf(name, position).id,
        timelineId: seeded.other.id,
        sessionId: seeded.session.id,
        tenant: seeded.session.tenant,
        content,
        producedBy: "heuristic",
      }),
    );
    await world.uow.commit();
  },
);

async function writeEdgeVector(
  world: SearchQueryWorld,
  edge: string,
  position: number,
  name: string,
  vector: readonly number[],
  model: string,
): Promise<void> {
  const seeded = world.seeded(name);
  await world.uow.vectors.write(
    newSessionVector({
      ownerKind: VectorOwnerKind.Edge,
      ownerId: edgeOwnerId(world.turnOf(name, position).id, edge as TurnEdgeKind),
      tenant: seeded.session.tenant,
      sessionId: seeded.session.id,
      model,
      vector,
    }),
  );
  await world.uow.commit();
}

steps.step(
  "the {word} edge of turn {int} of {string} has a vector of {string}",
  async (world: SearchQueryWorld, edge: string, position: number, name: string, text: string) => {
    await writeEdgeVector(world, edge, position, name, hashEmbedding(text), EMBED_MODEL);
  },
);

steps.step(
  "the {word} edge of turn {int} of {string} has a vector of {string} made by {string}",
  async (world: SearchQueryWorld, edge: string, position: number, name: string, text: string, model: string) => {
    await writeEdgeVector(world, edge, position, name, hashEmbedding(text), model);
  },
);

steps.step(
  "the {word} edge of turn {int} of {string} has a vector of {string} cut to {int} dimensions",
  async (world: SearchQueryWorld, edge: string, position: number, name: string, text: string, size: number) => {
    await writeEdgeVector(world, edge, position, name, hashEmbedding(text).slice(0, size), EMBED_MODEL);
  },
);

steps.step("the summary of turn {int} of {string} has a vector of {string}", async (world: SearchQueryWorld, position: number, name: string, text: string) => {
  const seeded = world.seeded(name);
  const summary = await world.uow.summaries.turnSummary(world.turnOf(name, position).id, seeded.timeline.id);
  await world.uow.vectors.write(
    newSessionVector({
      ownerKind: VectorOwnerKind.TurnSummary,
      ownerId: summary!.id,
      tenant: seeded.session.tenant,
      sessionId: seeded.session.id,
      model: EMBED_MODEL,
      vector: hashEmbedding(text),
    }),
  );
  await world.uow.commit();
});

steps.step("a fact {string} in the session {string} says {string}", async (world: SearchQueryWorld, id: string, name: string, statement: string) => {
  const seeded = world.seeded(name);
  const turn = await seedTurn(world.uow, seeded.session, seeded.timeline, 90 + (world.facts += 1), { tenant: seeded.session.tenant, state: SessionTurnState.FinalAnswer });
  const memory = newSessionMemory({
    sessionId: seeded.session.id,
    timelineId: seeded.timeline.id,
    sourceTurnId: turn.id,
    kind: "fact",
    statement,
    tenant: seeded.session.tenant,
    agentRef: seeded.session.agentRef,
    sessionType: seeded.session.sessionType,
    ownerId: seeded.session.ownerId,
  });
  memory.id = id;
  await world.uow.memories.add(memory);
  await world.uow.commit();
});

steps.step("the type {string} shares its facts with the tenant", async (world: SearchQueryWorld, type: string) => {
  await world.uow.sessionTypes.addSettings(
    newSessionTypeSettings({
      sessionType: type,
      version: 1,
      config: { operations: { memory: { options: { visibility: "tenant" } } } } as never,
      runtime: { graph: "chat", harness: null },
    }),
  );
  await world.uow.commit();
});

// ── the host ───────────────────────────────────────────────────────────────────

steps.step("the host embeds with {string}", (world: SearchQueryWorld, model: string) => {
  world.embedding = MemoryEmbeddingSchema.parse({ model });
});

steps.step("the host embeds with nothing", (world: SearchQueryWorld) => {
  world.embedding = null;
});

steps.step("the embedder is down", (world: SearchQueryWorld) => {
  world.embedderDown = true;
});

steps.step("the access policy is a team policy", (world: SearchQueryWorld) => {
  world.policy = new TeamPolicy(world.teams);
});

steps.step("{string} is in the team {string}", (world: SearchQueryWorld, person: string, team: string) => {
  world.teams.set(person, team);
});

// ── searches ───────────────────────────────────────────────────────────────────

type Doc = Record<string, unknown> & { scan_rows?: number; clock_ms_per_row?: number; timeout_ms?: number };

/** The test-only knobs of a docstring: how many rows a grep may look at, and a clock that runs per row. */
function budgetOf(doc: Doc): { rows?: number; timeoutMs?: number; now?: () => number } {
  let ticks = 0;
  return {
    ...(doc.scan_rows === undefined ? {} : { rows: doc.scan_rows }),
    ...(doc.timeout_ms === undefined ? {} : { timeoutMs: doc.timeout_ms }),
    ...(doc.clock_ms_per_row === undefined ? {} : { now: (): number => (ticks += doc.clock_ms_per_row as number) }),
  };
}

function withoutKnobs(doc: Doc): Record<string, unknown> {
  const { scan_rows: _rows, clock_ms_per_row: _clock, timeout_ms: _timeout, ...rest } = doc;
  return rest;
}

async function attempt(world: SearchQueryWorld, work: () => Promise<void>): Promise<void> {
  world.error = null;
  world.history = null;
  world.memory = null;
  try {
    await work();
  } catch (error) {
    if (error instanceof SessionError) {
      world.error = error;
      return;
    }
    throw error;
  }
}

steps.step("{string} of tenant {string} searches session history with", async (world: SearchQueryWorld, person: string, tenant: string, text: string) => {
  const doc = JSON.parse(world.fill(text)) as Doc;
  await attempt(world, async () => {
    const request = historyRequestOf(SessionHistoryRequestSchema.parse(withoutKnobs(doc)));
    world.history = await searchSessionHistory(world.env, {
      ...request,
      tenant,
      caller: world.caller(person),
      embedding: world.embedding,
      scanBudget: budgetOf(doc),
    });
  });
});

steps.step("{string} of tenant {string} searches memory with", async (world: SearchQueryWorld, person: string, tenant: string, text: string) => {
  const doc = JSON.parse(world.fill(text)) as Doc;
  await attempt(world, async () => {
    world.memory = await searchSessionMemory(world.env, {
      tenant,
      caller: world.caller(person),
      audience: { ownerId: person, privileged: false },
      query: MemoryQuerySchema.parse({ match: MemoryMatchSchema.parse(withoutKnobs(doc)) }),
      embedding: world.embedding,
      scanBudget: budgetOf(doc),
    });
  });
});

// ── what came back ─────────────────────────────────────────────────────────────

function found(world: SearchQueryWorld): SessionHistoryResult {
  if (world.history === null) {
    throw new Error(`no result: ${world.error === null ? "no search ran" : `the search was refused (${world.error.code}: ${world.error.message})`}`);
  }
  return world.history;
}

steps.step("the hits are {string}", (world: SearchQueryWorld, expected: string) => {
  expect(found(world).hits.map((hit) => world.render(hit)).join(", ")).toBe(expected);
});

steps.step("there are no hits", (world: SearchQueryWorld) => {
  expect(found(world).hits).toHaveLength(0);
});

steps.step("the memory hits are {string}", (world: SearchQueryWorld, expected: string) => {
  expect((world.memory?.hits ?? []).map((hit) => hit.memory.id).join(", ")).toBe(expected);
});

steps.step("the search was refused with {string}", (world: SearchQueryWorld, code: string) => {
  expect(world.error?.code).toBe(code);
});

steps.step("the refusal allows {string}", (world: SearchQueryWorld, modes: string) => {
  expect((world.error?.detail?.["allowed"] as string[]).join(", ")).toBe(modes);
  expect(world.error?.message).toContain(modes);
});

steps.step("the search is semantic", (world: SearchQueryWorld) => {
  expect((world.history ?? world.memory)?.semantic).toBe(true);
});

steps.step("the search is not semantic", (world: SearchQueryWorld) => {
  expect((world.history ?? world.memory)?.semantic).toBe(false);
});

steps.step("the search is truncated by {string}", (world: SearchQueryWorld, reason: string) => {
  const result = world.history ?? world.memory;
  expect(result?.truncated).toBe(true);
  expect<string | undefined>(result?.bound?.reason).toBe(reason);
});

steps.step("the search is not truncated", (world: SearchQueryWorld) => {
  expect((world.history ?? world.memory)?.truncated).toBe(false);
});

steps.step("the hit {int} has relevance below {float}", (world: SearchQueryWorld, index: number, ceiling: number) => {
  expect(found(world).hits[index - 1]!.relevance).toBeLessThan(ceiling);
});

steps.step("the hit {int} has relevance above {float}", (world: SearchQueryWorld, index: number, floor: number) => {
  expect(found(world).hits[index - 1]!.relevance).toBeGreaterThan(floor);
});

steps.step("the hit {int} is semantic", (world: SearchQueryWorld, index: number) => {
  expect(found(world).hits[index - 1]!.semantic).toBe(true);
});

steps.step("the hit {int} has a snippet containing {string}", (world: SearchQueryWorld, index: number, part: string) => {
  expect(found(world).hits[index - 1]!.snippet).toContain(part);
});

steps.step("the hit {int} is of the kind {string} at {string}", (world: SearchQueryWorld, index: number, kind: string, path: string) => {
  const hit = found(world).hits[index - 1]!;
  expect<string>(hit.kind).toBe(kind);
  expect(hit.path).toBe(`sessions/${hit.sessionId}/turns/${path}`);
});

steps.step("the available modes are {string} with the host's embedding and {string} without", async (world: SearchQueryWorld, withModel: string, without: string) => {
  const { searchModesOf } = await import("@agent-harness/sessions/search/Modes");
  expect(searchModesOf(MemoryEmbeddingSchema.parse({ model: EMBED_MODEL })).join(", ")).toBe(withModel);
  expect(searchModesOf(null).join(", ")).toBe(without);
  void world;
});

// ── the policy and the query agree ─────────────────────────────────────────────

steps.step("the policy's visibility agrees with what it lets {string} view", async (world: SearchQueryWorld, person: string) => {
  const caller = world.caller(person);
  const visibility = world.policy.visibility(caller);
  for (const [name, { session }] of world.sessions) {
    expect(`${name}:${visibilityAllows(visibility, session)}`).toBe(`${name}:${world.policy.canView(caller, session)}`);
  }
});

steps.step("a history search of everything by {string} in tenant {string} finds exactly the sessions the policy lets them view", async (world: SearchQueryWorld, person: string, tenant: string) => {
  const caller = world.caller(person);
  const viewable = [...world.sessions]
    .filter(([, { session }]) => session.tenant === tenant && world.policy.canView(caller, session))
    .map(([name]) => name)
    .sort();
  const result = await searchSessionHistory(world.env, { tenant, caller, mode: "glob", glob: "**", timeline: "all", embedding: world.embedding });
  const seen = [...new Set(result.hits.map((hit) => world.render(hit).split("/")[0] as string))].sort();
  expect(seen).toEqual(viewable);
});
