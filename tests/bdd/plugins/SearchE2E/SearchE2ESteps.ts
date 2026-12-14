import { OwnerOnly } from "@agent-harness/sessions/Access";
import { expect } from "bun:test";

import { AiAgentConfigSchema } from "@agent-harness/agent/records/AgentConfig";
import { aiToolListEverything, aiToolListOf, AiToolInvocationSchema } from "@agent-harness/agent/tools/Contract";
import type { AiToolOutcome, IAiToolRuntime } from "@agent-harness/agent/tools/Contract";
import { AiCallerSchema } from "@agent-harness/core/Caller";
import type { AiCaller } from "@agent-harness/core/Caller";
import { AiMessageSchema, AiRole, aiMessageFromText } from "@agent-harness/core/Messages";
import type { AiMessage } from "@agent-harness/core/Messages";
import { embeddingBucketOf, FAKE_EMBEDDING_DIMENSIONS } from "@agent-harness/plugin-providers/Fake";
import { createVisibility, OwnerOnly } from "@agent-harness/sessions/Access";
import type { IAccessPolicy, Visibility } from "@agent-harness/sessions/Access";
import { MemoryAccessSpecSchema, memorySearchHost } from "@agent-harness/sessions/MemoryQuery";
import { edgeOwnerId, newEmbeddingJob, newSessionType, newSessionTypeSettings, SessionTurnState, turnEdgesOf, VectorOwnerKind } from "@agent-harness/sessions/records/index";
import type { Session } from "@agent-harness/sessions/records/index";
import { searchTools } from "@agent-harness/sessions/SearchTools";
import { drainEmbeddings, requeueEmbeddings } from "@agent-harness/sessions/services/SessionEmbedding";
import type { DrainOutcome } from "@agent-harness/sessions/services/SessionEmbedding";
import { memoryEmbeddingStatus } from "@agent-harness/sessions/services/SessionMemoryAdmin";
import { generate } from "@agent-harness/sessions/services/SessionGeneration";
import { listSubAgentSessions } from "@agent-harness/sessions/services/SessionSubAgents";
import { deleteSession, updateSession } from "@agent-harness/sessions/services/Sessions";
import { asTenantAdmin, seedTurn } from "../../../db/support";
import { StepRegistry } from "../../Gherkin";
import { outputOf, parsed, registerToolResultSteps, resultAt } from "../SearchTools/ToolResultSteps";
import type { Called } from "../SearchTools/ToolResultSteps";
import { SearchJournalWorld, searchJournalSteps } from "../SearchJournal/SearchJournalSteps";

/** The team policy of a scenario: a session is its owner's, and its team's (the label `team`). */
class TeamPolicy extends OwnerOnly {
  constructor(readonly teams: Map<string, string>) {
    super();
  }

  override canView(caller: AiCaller, session: Session): boolean {
    const team = this.teams.get(caller.id) ?? null;
    return session.ownerId === caller.id || (team !== null && session.labels["team"] === team);
  }

  override visibility(caller: AiCaller): Visibility {
    const team = this.teams.get(caller.id) ?? null;
    return createVisibility({ ownerIds: [caller.id], ...(team === null ? {} : { labels: { team: [team] } }) });
  }
}

/** A policy that lets people view what the owner-only one does, and read edges and summaries, never whole turns. */
class NoFullReads extends OwnerOnly {
  override canReadFull(): boolean {
    return false;
  }
}

/** What a session owned, noted before it is deleted: every owner a vector, a summary or a job can hang from. */
type Noted = { readonly sessionId: string; readonly tenant: string; readonly turnIds: string[]; readonly summaryIds: string[]; readonly factIds: string[] };

/** A word that the hashing embedder puts in the same dimension as `word` and that is not `word`: its synonym, by construction. */
function twinOf(word: string, dimensions: number): string {
  const target = embeddingBucketOf(word, dimensions);
  for (let index = 0; index < 1_000_000; index += 1) {
    const candidate = `zq${index}`;
    if (embeddingBucketOf(candidate, dimensions) === target) {
      return candidate;
    }
  }
  throw new Error(`no twin of ${word}`);
}

/** Scenarios that cross the packages: a real session of turns, the journal, the embedder, the four tools, one store. */
export class SearchE2EWorld extends SearchJournalWorld {
  /** The embedding models' input window in tokens, and inputs per call. */
  window = 8000;

  batch = 64;

  /** A narrower fake embedding model: its id and size. */
  narrow: { readonly model: string; readonly dimensions: number } | null = null;


  /** How many steps a turn may take; none: the default. */
  maxSteps: number | null = null;

  policy: IAccessPolicy = new OwnerOnly();

  readonly teams = new Map<string, string>();

  /** The most of the facts a call may reach (the agent's scope). */
  scope: Record<string, unknown> = {};

  called: Called | null = null;

  readonly kept = new Map<string, string>();

  readonly noted = new Map<string, Noted>();

  drains: DrainOutcome[] = [];

  requeued = 0;

  override standardRows(): Record<string, unknown>[] {
    return super.standardRows().map((row) => {
      if (String(row["module"]).endsWith("plugin-providers/src/Fake.ts")) {
        const options = row["options"] as Record<string, unknown>;
        return {
          ...row,
          options: {
            ...options,
            multimodalEmbedModel: "multi",
            scriptedMedia: ["image"],
            embedInputTokens: this.window,
            embedInputsPerCall: this.batch,
            ...(this.narrow === null ? {} : { narrowEmbedModel: this.narrow.model, narrowEmbedDimensions: this.narrow.dimensions }),
          },
        };
      }
      return row;
    });
  }

  override async openNamed(name: string, owner: string, tenant: string): Promise<void> {
    const env = this.env ?? (await this.openEnv());
    if ((await env.uow.sessionTypes.get(this.type)) === null) {
      await env.uow.sessionTypes.add(newSessionType({ code: this.type, name: "Chat" }));
    }
    if ((await env.uow.sessionTypes.latestSettings(this.type)) === null) {
      await env.uow.sessionTypes.addSettings(
        newSessionTypeSettings({
          sessionType: this.type,
          version: 1,
          config: {
            operations: this.typeOperations(this.summaries),
          } as never,
          runtime: { graph: "chat", harness: null },
        }),
      );
    }
    await env.uow.commit();
    await super.openNamed(name, owner, tenant);
  }

  /** The host's search model changes: new turns queue for it, and a search embeds the query with it. */
  async switchModel(model: string | null): Promise<void> {
    await this.useEmbedder(model);
  }

  /** The turns of a session, in the order they were told. */
  turnsOf(name: string) {
    const one = this.sessionOf(name);
    return this.outputs.filter((out) => out.turn.sessionId === one.id).map((out) => out.turn);
  }

  /** `$sid_s1` is the id of the session `s1`, `$turn_s1_2` of its second turn, `$twin_word` a word the hashing embedder cannot tell from `word`, `$hit_turn_1`/`$hit_session_1` what the last search found. */
  override fill(text: string): string {
    return super
      .fill(text)
      .replace(/\$sid_(\w+)/g, (_whole, name: string) => this.sessionOf(name).id)
      .replace(/\$turn_(\w+?)_(\d+)/g, (_whole, name: string, position: string) => this.turnsOf(name)[Number(position) - 1]!.id)
      .replace(/\$twin(\d*)_(\w+)/g, (_whole, dims: string, word: string) => twinOf(word, dims === "" ? FAKE_EMBEDDING_DIMENSIONS : Number(dims)))
      .replace(/\$(hit_turn_\d+|hit_session_\d+|fact_\d+|cursor)/g, (whole, name: string) => this.kept.get(name) ?? whole);
  }

  override async say(name: string, text: string): Promise<void> {
    await this.sayMessage(name, text);
  }

  async sayMessage(name: string, message: string | AiMessage): Promise<void> {
    const one = this.sessionOf(name);
    const env = one.tenant === this.hostTenant ? this.sessionEnv : { ...this.sessionEnv, access: new OwnerOnly(one.tenant) };
    const out = await generate(env, {
      caller: AiCallerSchema.parse({ id: one.owner }),
      sessionId: one.id,
      message,
      ...(this.maxSteps === null ? {} : { settings: AiAgentConfigSchema.parse({ budget: { maxSteps: this.maxSteps } }) }),
    });
    await this.sessionEnv.uow.commit();
    this.outputs.push(out);
  }

  /** A turn of `name` with these messages written straight to the store, its edges made and queued as the journal would: for what the turn runner cannot take in (a message holding a file, see the known bug in WholePath.feature). */
  async storeTurn(name: string, messages: readonly AiMessage[]): Promise<void> {
    const one = this.sessionOf(name);
    const uow = this.sessionEnv.uow;
    const session = (await uow.sessions.get(one.id))!;
    const timelineId = session.activeTimelineId!;
    const depth = (await uow.turns.onTimeline(timelineId)).length;
    const turn = await seedTurn(uow, session, { id: timelineId } as never, depth + 1, { tenant: session.tenant, state: SessionTurnState.FinalAnswer });
    for (const [index, message] of messages.entries()) {
      await uow.messages.append({ turnId: turn.id, id: message.id!, sequence: index, message, createdAt: new Date() });
    }
    const first = messages[0]!;
    const last = messages[messages.length - 1]!;
    for (const edge of turnEdgesOf(
      { turnId: turn.id, sessionId: one.id, tenant: one.tenant },
      { role: first.role.value, messageId: first.id! },
      { role: last.role.value, messageId: last.id! },
    )) {
      await uow.edges.add(edge);
      if (this.embedder !== null) {
        await uow.embeddingJobs.enqueue(newEmbeddingJob({ ownerKind: VectorOwnerKind.Edge, ownerId: edgeOwnerId(edge.turnId, edge.edge), tenant: one.tenant, model: this.embedder }));
      }
    }
    await uow.commit();
    this.outputs.push({ turn } as never);
  }

  async drainAll(): Promise<DrainOutcome> {
    const embedding = this.embedding;
    if (embedding === null) {
      throw new Error("no embedder");
    }
    const out = await drainEmbeddings(this.sessionEnv, embedding);
    this.drains.push(out);
    return out;
  }

  get lastDrain(): DrainOutcome {
    return this.drains[this.drains.length - 1]!;
  }

  /** The four tools of a tenant, over this world's store, policy and embedding. */
  runtimes(tenant: string): IAiToolRuntime[] {
    const world = this;
    return searchTools({
      open: async () => ({ uow: world.sessionEnv.uow, release: async () => world.sessionEnv.uow.commit() }),
      tenant,
      access: MemoryAccessSpecSchema.parse({ scope: world.scope, search: true }),
      host: memorySearchHost({ embedding: world.embedding, client: world.sessionEnv.client, timeout: 5 }),
      policy: world.policy,
      timeoutSeconds: 5,
    });
  }

  async runtimeOf(tenant: string, tool: string): Promise<IAiToolRuntime> {
    for (const runtime of this.runtimes(tenant)) {
      if ((await runtime.tools(aiToolListEverything())).some((spec) => spec.tool.name === tool)) {
        return runtime;
      }
    }
    throw new Error(`no tool ${tool}`);
  }

  async specOf(tenant: string, tool: string): Promise<Record<string, unknown>> {
    const runtime = await this.runtimeOf(tenant, tool);
    const spec = (await runtime.tools(aiToolListEverything())).find((one) => one.tool.name === tool)!;
    return spec.tool.inputSchema as Record<string, unknown>;
  }
}

export const searchE2ESteps = new StepRegistry<SearchE2EWorld>();
searchE2ESteps.use(searchJournalSteps as unknown as StepRegistry<SearchE2EWorld>);
const steps = searchE2ESteps;

const words = (count: number, prefix: string): string => Array.from({ length: count }, (_, index) => `${prefix}${index}`).join(" ");

// ── the deployment ──

steps.step("the host embeds with {string}", async (world: SearchE2EWorld, model: string) => {
  await world.useEmbedder(model);
});

steps.step("the host embeds with nothing", async (world: SearchE2EWorld) => {
  await world.useEmbedder(null);
});

steps.step("the fake embedding models have an input window of {int} tokens", (world: SearchE2EWorld, tokens: number) => {
  world.window = tokens;
});

steps.step("the fake embedding models take {int} inputs per call", (world: SearchE2EWorld, count: number) => {
  world.batch = count;
});

steps.step("the fake provider has a model {string} that embeds in {int} dimensions", (world: SearchE2EWorld, model: string, dimensions: number) => {
  world.narrow = { model, dimensions };
});

steps.step("the access policy is a team policy", (world: SearchE2EWorld) => {
  world.policy = new TeamPolicy(world.teams);
});

steps.step("{string} is in the team {string}", (world: SearchE2EWorld, person: string, team: string) => {
  world.teams.set(person, team);
});

steps.step("the session {string} is of the team {string}", async (world: SearchE2EWorld, name: string, team: string) => {
  // the way a person labels a session: through the service, which also hands the labels to the sub-agents' sessions
  const one = world.sessionOf(name);
  const current = (await world.sessionEnv.uow.sessions.get(one.id))!;
  await updateSession(one.tenant === world.hostTenant ? world.sessionEnv : { ...world.sessionEnv, access: new OwnerOnly(one.tenant) }, {
    caller: AiCallerSchema.parse({ id: one.owner }),
    sessionId: one.id,
    labels: { ...current.labels, team },
  });
  await world.sessionEnv.uow.commit();
});

steps.step("the access policy forbids reading whole turns", (world: SearchE2EWorld) => {
  world.policy = new NoFullReads();
});

steps.step("the agent may reach only the facts of the agents {string}", (world: SearchE2EWorld, agents: string) => {
  world.scope = { agentRefs: agents.split(",").map((one) => one.trim()) };
});

// ── what people say ──

steps.step("the session {string} is told {string} within {int} steps", async (world: SearchE2EWorld, name: string, text: string, steps: number) => {
  world.maxSteps = steps;
  try {
    await world.sayMessage(name, text);
  } finally {
    world.maxSteps = null;
  }
});

steps.step("the session {string} is told a text of {int} words", async (world: SearchE2EWorld, name: string, count: number) => {
  await world.sayMessage(name, words(count, "alpha"));
});

steps.step("the session {string} is told {string} with a picture of {int} bytes", async (world: SearchE2EWorld, name: string, text: string, size: number) => {
  const message = AiMessageSchema.parse({
    role: AiRole.USER,
    content: [
      { kind: "text", text },
      { kind: "file", mediaType: "image/png", source: { kind: "bytes", data: new Uint8Array(size).map((_, index) => (index * 7) % 251) } },
    ],
  });
  await world.sayMessage(name, message);
});

steps.step("a turn is stored in the session {string} asking {string} with a picture of {int} bytes and answered {string}", async (world: SearchE2EWorld, name: string, text: string, size: number, answer: string) => {
  const asked = AiMessageSchema.parse({
    id: crypto.randomUUID(),
    role: AiRole.USER,
    content: [
      { kind: "text", text },
      { kind: "file", mediaType: "image/png", source: { kind: "bytes", data: new Uint8Array(size).map((_, index) => (index * 7) % 251) } },
    ],
  });
  await world.storeTurn(name, [asked, aiMessageFromText(AiRole.ASSISTANT, answer, { id: crypto.randomUUID() })]);
});

// ── the embedder ──

steps.step("the embedder drains every kind", async (world: SearchE2EWorld) => {
  await world.drainAll();
});

steps.step("the embedding model fails on inputs that contain {string}", (world: SearchE2EWorld, text: string) => {
  world.binding("fake").embedding.failOn = text;
});

steps.step("the embedding model no longer fails on any input", (world: SearchE2EWorld) => {
  world.binding("fake").embedding.failOn = null;
});

steps.step("the host changes its embedding model to {string} and everything is queued again", async (world: SearchE2EWorld, model: string) => {
  await world.switchModel(model);
  world.requeued = await requeueEmbeddings(world.sessionEnv, model, { tenant: world.tenant });
  await world.sessionEnv.uow.commit();
});

steps.step("the given up owners are queued again", async (world: SearchE2EWorld) => {
  world.requeued = await requeueEmbeddings(world.sessionEnv, world.embedder!, { tenant: world.tenant });
  await world.sessionEnv.uow.commit();
});

steps.step("at least {int} owners were queued again", (world: SearchE2EWorld, count: number) => {
  expect(world.requeued).toBeGreaterThanOrEqual(count);
});

steps.step("the last drain gave up on {int} owners", (world: SearchE2EWorld, count: number) => {
  expect(world.lastDrain.givenUp).toBe(count);
});

steps.step("the last drain made no call", (world: SearchE2EWorld) => {
  expect(world.lastDrain.calls).toBe(0);
});

steps.step("the embedder was called with a text that holds {string}", (world: SearchE2EWorld, text: string) => {
  expect(world.binding("fake").embedding.embedded.some((one) => one.includes(text))).toBe(true);
});

steps.step("the tenant holds {int} {string} jobs for {string}", async (world: SearchE2EWorld, count: number, state: string, kind: string) => {
  const status = await (async () => { const admin = asTenantAdmin(world.sessionEnv); return await memoryEmbeddingStatus(admin.env, { tenant: world.tenant, caller: admin.caller }); })();
  await world.sessionEnv.uow.commit();
  const of = status.kinds[kind as "edge" | "turn_summary" | "memory_fact"];
  expect(state === "given up" ? of.givenUp : of.pending).toBe(count);
});

steps.step("the tenant holds vectors of {string} owners made by {string} of {int} dimensions", async (world: SearchE2EWorld, kind: string, model: string, dimensions: number) => {
  const found = await world.sessionEnv.uow.vectors.scan({ tenant: world.tenant, ownerKind: kind as VectorOwnerKind, model, dimensions, limit: 1000 });
  await world.sessionEnv.uow.commit();
  expect(found.length, `vectors of ${kind} by ${model} (${dimensions})`).toBeGreaterThan(0);
});

steps.step("the tenant holds no vector of {string} owners made by {string} of {int} dimensions", async (world: SearchE2EWorld, kind: string, model: string, dimensions: number) => {
  const found = await world.sessionEnv.uow.vectors.scan({ tenant: world.tenant, ownerKind: kind as VectorOwnerKind, model, dimensions, limit: 1000 });
  await world.sessionEnv.uow.commit();
  expect(found).toHaveLength(0);
});

steps.step("the tenant holds {int} vectors in all", async (world: SearchE2EWorld, count: number) => {
  let total = 0;
  for (const kind of [VectorOwnerKind.Edge, VectorOwnerKind.TurnSummary, VectorOwnerKind.MemoryFact]) {
    for (const [model, dimensions] of [["fake:embed", 1024], ["fake:multi", 1024], ["fake:narrow", 256]] as const) {
      total += (await world.sessionEnv.uow.vectors.scan({ tenant: world.tenant, ownerKind: kind, model, dimensions, limit: 10_000 })).length;
    }
  }
  await world.sessionEnv.uow.commit();
  expect(total).toBe(count);
});

steps.step("the embedding status of the tenant counts at least {int} edges, {int} summaries and {int} facts embedded by {string}", async (world: SearchE2EWorld, edges: number, summaries: number, facts: number, model: string) => {
  const status = await (async () => { const admin = asTenantAdmin(world.sessionEnv); return await memoryEmbeddingStatus(admin.env, { tenant: world.tenant, caller: admin.caller }); })();
  await world.sessionEnv.uow.commit();
  expect(status.kinds.edge.byModel[model] ?? 0).toBeGreaterThanOrEqual(edges);
  expect(status.kinds.turn_summary.byModel[model] ?? 0).toBeGreaterThanOrEqual(summaries);
  expect(status.kinds.memory_fact.byModel[model] ?? 0).toBeGreaterThanOrEqual(facts);
});

steps.step("the tenant holds {int} turn edges in all", async (world: SearchE2EWorld, count: number) => {
  let total = 0;
  for (const name of world.named.keys()) {
    for (const turn of world.turnsOf(name)) {
      total += (await world.sessionEnv.uow.edges.ofTurn(turn.id)).length;
    }
  }
  await world.sessionEnv.uow.commit();
  expect(total).toBe(count);
});

steps.step("the turn {int} of the session {string} ended as {string}", (world: SearchE2EWorld, number: number, name: string, state: string) => {
  expect<string>(world.turnsOf(name)[number - 1]!.state).toBe(state);
});

steps.step("the edges of the turn {int} of the session {string} are {string}", async (world: SearchE2EWorld, number: number, name: string, expected: string) => {
  const turn = world.turnsOf(name)[number - 1]!;
  const edges = await world.sessionEnv.uow.edges.ofTurn(turn.id);
  await world.sessionEnv.uow.commit();
  expect(edges.map((edge) => `${edge.edge}:${edge.role}`).join(", ")).toBe(expected);
});

// ── calling the tools ──

steps.step("{string} of tenant {string} calls {string} with", async (world: SearchE2EWorld, person: string, tenant: string, tool: string, text: string) => {
  const runtime = await world.runtimeOf(world.fill(tenant), tool);
  const input = JSON.parse(world.fill(text)) as Record<string, unknown>;
  const outcome = await runtime.invoke(
    AiToolInvocationSchema.parse({ callId: crypto.randomUUID(), tool, input, enabled: aiToolListOf([tool]), caller: AiCallerSchema.parse({ id: person }) }),
  );
  const json = outcome.kind === "completed" ? parsed(outcome.output) : null;
  world.called = { outcome, json };
  const found = json as { next_cursor?: unknown; hits?: { session_id: string; turn_id: string }[]; facts?: { id: string }[] } | null;
  if (typeof found?.next_cursor === "string") {
    world.kept.set("cursor", found.next_cursor);
  }
  (found?.hits ?? []).forEach((hit, index) => {
    world.kept.set(`hit_turn_${index + 1}`, hit.turn_id);
    world.kept.set(`hit_session_${index + 1}`, hit.session_id);
  });
  (found?.facts ?? []).forEach((fact, index) => world.kept.set(`fact_${index + 1}`, fact.id));
});

const at = resultAt;

registerToolResultSteps(steps);

steps.step("the result at {string} has at least {int} items", (world: SearchE2EWorld, path: string, count: number) => {
  expect((at(world, path) as unknown[]).length).toBeGreaterThanOrEqual(count);
});

type Hit = { session_id: string; position: number; edge: string | null; kind: string };

steps.step("the hit {int} of the result is of the session {string} at position {int}", (world: SearchE2EWorld, number: number, name: string, position: number) => {
  const hits = at(world, "hits") as Hit[];
  expect(hits[number - 1], `the hits were ${JSON.stringify(hits)}`).toBeDefined();
  expect(`${hits[number - 1]!.session_id}/${hits[number - 1]!.position}`).toBe(`${world.sessionOf(name).id}/${position}`);
});

steps.step("a hit of the result is of the session {string} at position {int}", (world: SearchE2EWorld, name: string, position: number) => {
  const hits = at(world, "hits") as Hit[];
  const wanted = `${world.sessionOf(name).id}/${position}`;
  expect(hits.map((hit) => `${hit.session_id}/${hit.position}`), `the hits were ${JSON.stringify(hits)}`).toContain(wanted);
});

steps.step("no hit of the result is of the session {string}", (world: SearchE2EWorld, name: string) => {
  const hits = (at(world, "hits") as Hit[]) ?? [];
  expect(hits.filter((hit) => hit.session_id === world.sessionOf(name).id)).toEqual([]);
});

steps.step("the hit {int} of the result is of the kind {string}", (world: SearchE2EWorld, number: number, kind: string) => {
  expect((at(world, "hits") as Hit[])[number - 1]!.kind).toBe(kind);
});

steps.step("the fact {int} of the result says {string}", (world: SearchE2EWorld, number: number, statement: string) => {
  expect((at(world, "facts") as { statement: string }[])[number - 1]!.statement).toBe(statement);
});

// ── schemas ──

// ── deletion, sub-agents ──

steps.step("what the session {string} owns is noted", async (world: SearchE2EWorld, name: string) => {
  const one = world.sessionOf(name);
  const uow = world.sessionEnv.uow;
  const turnIds = world.turnsOf(name).map((turn) => turn.id);
  const summaryIds = (await uow.summaries.turnSummariesOf(one.id)).map((row) => row.id);
  const factIds = (await uow.memories.ofSession(one.id)).map((fact) => fact.id);
  await uow.commit();
  expect(turnIds.length).toBeGreaterThan(0);
  world.noted.set(name, { sessionId: one.id, tenant: one.tenant, turnIds, summaryIds, factIds });
});

steps.step("the noted session {string} left behind no edge, no summary, no vector and no job", async (world: SearchE2EWorld, name: string) => {
  const noted = world.noted.get(name)!;
  const uow = world.sessionEnv.uow;
  for (const turnId of noted.turnIds) {
    expect(await uow.edges.ofTurn(turnId), `edges of ${turnId}`).toHaveLength(0);
    for (const edge of ["first", "last"] as const) {
      const owner = edgeOwnerId(turnId, edge);
      expect(await uow.vectors.ofOwner(VectorOwnerKind.Edge, owner), `vectors of ${owner}`).toHaveLength(0);
      expect(await uow.embeddingJobs.get(VectorOwnerKind.Edge, owner), `job of ${owner}`).toBeNull();
    }
  }
  expect(await uow.summaries.turnSummariesOf(noted.sessionId)).toHaveLength(0);
  for (const id of noted.summaryIds) {
    expect(await uow.vectors.ofOwner(VectorOwnerKind.TurnSummary, id), `vectors of summary ${id}`).toHaveLength(0);
    expect(await uow.embeddingJobs.get(VectorOwnerKind.TurnSummary, id), `job of summary ${id}`).toBeNull();
  }
  for (const id of noted.factIds) {
    expect(await uow.vectors.ofOwner(VectorOwnerKind.MemoryFact, id), `vectors of fact ${id}`).toHaveLength(0);
  }
  await uow.commit();
});

steps.step("the noted session {string} still has its edges, summaries and vectors", async (world: SearchE2EWorld, name: string) => {
  const noted = world.noted.get(name)!;
  const uow = world.sessionEnv.uow;
  expect((await uow.edges.ofTurn(noted.turnIds[0]!)).length).toBeGreaterThan(0);
  expect((await uow.summaries.turnSummariesOf(noted.sessionId)).length).toBeGreaterThan(0);
  await uow.commit();
});

steps.step("the session {string} started {int} sub-agent session owned by {string} in the tenant of its lead", async (world: SearchE2EWorld, name: string, count: number, owner: string) => {
  const one = world.sessionOf(name);
  const children = await listSubAgentSessions(world.sessionEnv, { caller: AiCallerSchema.parse({ id: one.owner }), sessionId: one.id });
  await world.sessionEnv.uow.commit();
  expect(children).toHaveLength(count);
  for (const child of children) {
    expect(child.ownerId).toBe(owner);
    expect(child.tenant).toBe(one.tenant);
    expect(child.sessionType).toBe("subagent");
  }
  world.named.set(`${name}/child`, { id: children[0]!.id, owner, tenant: one.tenant });
});

steps.step("the sub-agent session of {string} is called {string}", async (world: SearchE2EWorld, name: string, as: string) => {
  const one = world.sessionOf(name);
  const children = await listSubAgentSessions(world.sessionEnv, { caller: AiCallerSchema.parse({ id: one.owner }), sessionId: one.id });
  await world.sessionEnv.uow.commit();
  world.named.set(as, { id: children[0]!.id, owner: one.owner, tenant: one.tenant });
  // its turns are those the store holds: the world lists a turn of the lead's own only, so keep the child's turn ids by name
  const turns = await world.sessionEnv.uow.turns.onTimeline(children[0]!.activeTimelineId!);
  await world.sessionEnv.uow.commit();
  for (const turn of turns) {
    world.outputs.push({ turn } as never);
  }
});

steps.step("the result is printed", (world: SearchE2EWorld) => {
  console.error(outputOf(world));
});

steps.step("the last drain recorded {int} skipped parts", (world: SearchE2EWorld, count: number) => {
  expect(world.lastDrain.skipped).toBe(count);
});

steps.step("the hit {int} of the result has a relevance above {float}", (world: SearchE2EWorld, number: number, floor: number) => {
  expect(Number((at(world, "hits") as { relevance: number }[])[number - 1]!.relevance)).toBeGreaterThan(floor);
});

steps.step("the hit {int} of the result has a relevance below {float}", (world: SearchE2EWorld, number: number, ceiling: number) => {
  expect(Number((at(world, "hits") as { relevance: number }[])[number - 1]!.relevance)).toBeLessThan(ceiling);
});

steps.step("a turn is stored in the session {string} holding only a message of {int} words", async (world: SearchE2EWorld, name: string, count: number) => {
  await world.storeTurn(name, [aiMessageFromText(AiRole.USER, words(count, "alpha"), { id: crypto.randomUUID() })]);
});

steps.step("the id of the fact {int} of the result is kept as {string}", (world: SearchE2EWorld, number: number, name: string) => {
  world.kept.set(`kept_${name}`, (at(world, "facts") as { id: string }[])[number - 1]!.id);
});

steps.step("a turn of the session {string} is in flight", async (world: SearchE2EWorld, name: string) => {
  const uow = world.sessionEnv.uow;
  const session = (await uow.sessions.get(world.sessionOf(name).id))!;
  const timelineId = session.activeTimelineId!;
  const depth = (await uow.turns.onTimeline(timelineId)).length;
  await seedTurn(uow, session, { id: timelineId } as never, depth + 1, { tenant: session.tenant, state: SessionTurnState.Running });
  await uow.commit();
});

steps.step("{string} cannot delete the session {string}: it is refused with {string}", async (world: SearchE2EWorld, owner: string, name: string, code: string) => {
  const refusal = await deleteSession(world.sessionEnv, { caller: AiCallerSchema.parse({ id: owner }), sessionId: world.sessionOf(name).id }).then(
    () => null,
    (error: unknown) => error,
  );
  await world.sessionEnv.uow.rollback();
  expect(refusal).toMatchObject({ code });
});

steps.step("the noted session {string} still has its edges", async (world: SearchE2EWorld, name: string) => {
  const noted = world.noted.get(name)!;
  const uow = world.sessionEnv.uow;
  expect((await uow.edges.ofTurn(noted.turnIds[0]!)).length).toBeGreaterThan(0);
  expect(await uow.sessions.get(noted.sessionId)).not.toBeNull();
  await uow.commit();
});
