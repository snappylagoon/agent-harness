import { expect } from "bun:test";
import { resolve } from "node:path";

import { TraceKind, buildSessionTrace } from "@agent-harness/plugin-trace/Builder";
import { renderSessionTrace } from "@agent-harness/plugin-trace/Render";
import { FakeBinding } from "@agent-harness/plugin-providers/Fake";
import { textOfRequest } from "@agent-harness/plugin-providers/ScriptedChat";
import type { IBindingProviderEntry } from "@agent-harness/plugin-providers/Entry";
import { aiMessageText } from "@agent-harness/core/Messages";
import { OwnerOnly } from "@agent-harness/sessions/Access";
import { builtAgent, StaticAgentSource } from "@agent-harness/sessions/Agents";
import type { IAgentSource } from "@agent-harness/sessions/Agents";
import type { HostOptions } from "@agent-harness/host";
import { graphKind } from "@agent-harness/sessions/graphs/index";
import { MemoryEmbeddingSchema } from "@agent-harness/sessions/MemoryQuery";
import { newSessionType, newSessionTypeSettings } from "@agent-harness/sessions/records/index";
import type { SessionMemory } from "@agent-harness/sessions/records/index";
import { generate } from "@agent-harness/sessions/services/SessionGeneration";
import { regenerate } from "@agent-harness/sessions/services/SessionRegeneration";
import { deleteSession } from "@agent-harness/sessions/services/Sessions";
import { removeSessionMemory, searchSessionMemory } from "@agent-harness/sessions/services/SessionMemory";
import { MemoryAudienceSchema, MemoryMatchSchema, MemoryQuerySchema } from "@agent-harness/sessions/MemoryQuery";
import { drainMemoryEmbedding, requeueMemories } from "@agent-harness/sessions/services/SessionMemoryEmbedding";
import type { DrainOutcome } from "@agent-harness/sessions/services/SessionMemoryEmbedding";
import { AiCallerSchema } from "@agent-harness/core/Caller";
import type { MemoryEmbedding } from "@agent-harness/sessions/MemoryQuery";
import { seedSession } from "../../../db/support";
import { StepRegistry } from "../../Gherkin";
import { FullLoopWorld, fullLoopSteps } from "../FullLoop/FullLoopSteps";

const REPO_PLUGINS = resolve(import.meta.dir, "../../../../packages").replaceAll("\\", "/");

/** Where the scenario's storage is: the database the run was pointed at (`STORAGE_URL`), a file of its own otherwise. */
function storageUrl(dir: string): string {
  const url = process.env["STORAGE_URL"] ?? "";
  if (/^postgres/i.test(url)) {
    // one database for the run: scenarios are told apart by their tenant, which every scenario makes up for itself
    return url;
  }
  return `${/^sqlite/i.test(url) ? "sqlite" : "libsql"}:${dir}/data/memory.db`;
}

/** One session of a scenario: its id and whose it is. */
interface IScenarioSession {
  readonly id: string;
  readonly owner: string;
  readonly tenant: string;
}

/** A scenario of memory: sessions of several people and tenants on one store, with scripted models and a hashing embedder. */
export class MemoryWorld extends FullLoopWorld {
  /** Every scenario has a tenant of its own: a shared database (PostgreSQL) never mixes two scenarios' facts. */
  readonly tenant = `acme-${crypto.randomUUID().slice(0, 8)}`;
  /** The tenant the host acts in (its access policy is bound to it); the scenario's own unless a step says another. */
  hostTenant = this.tenant;

  /** The session type of the scenario (its settings are the scenario's). */
  readonly type = `chat-${this.tenant.slice(-8)}`;

  readonly named = new Map<string, IScenarioSession>();

  /** The `operations.memory` the type `chat` is given. */
  memory: Record<string, unknown> | null = null;

  /** What the agent definition says of the facts it may reach (`memory_access`). */
  access: Record<string, unknown> | null = null;

  /** The embedder (`<provider>:<model>`), or none: nothing is embedded and a search is full text only. */
  embedder: string | null = null;

  /** The model that judges how a new fact relates to the nearest kept ones (the type's `memory.resolve` executor), when the embedder resolves facts. */
  resolver: string | null = null;

  /** The side calls' models, by operation id (`memory.extract`): the agent's `operations` settings, built from them. */
  readonly sideModels: Record<string, string> = {};

  /** The agent's `operations` settings: each side call's first `chat` executor on its model. */
  get operations(): Record<string, unknown> {
    const out: Record<string, { operations: Record<string, unknown> }> = {};
    for (const [id, model] of Object.entries(this.sideModels)) {
      const [aspect, operation] = id.split(".") as [string, string];
      (out[aspect] ??= { operations: {} }).operations[operation] = { executors: [{ endpoint: "chat", model }] };
    }
    return out;
  }

  drained: DrainOutcome | undefined;

  /** What `memory_search` said, when a scenario called it. */
  searched = "";

  /** `$TENANT` in anything a feature writes is the scenario's tenant: the plugins file is written before a session opens. */
  override fill(text: string): string {
    return super.fill(text).replaceAll("$TENANT", this.tenant);
  }

  override standardRows(): Record<string, unknown>[] {
    return super.standardRows().map((row) => {
      const module = String(row["module"]);
      if (module.endsWith("plugin-storage/src/Storage.ts")) {
        return { ...row, options: { url: storageUrl(this.dir) } };
      }
      if (module.endsWith("plugin-providers/src/Fake.ts")) {
        return { ...row, options: { ...(row["options"] as object), embedModel: "embed" } };
      }
      return row;
    }).concat([this.embeddingRow()]);
  }

  /** The host's embedding model, now: set before the kernel boots it is the row's, after, the row is replaced and its dependents follow. */
  async useEmbedder(model: string | null): Promise<void> {
    this.embedder = model;
    if (this.kernel !== undefined) {
      await this.live.replace("embedding", { options: this.embeddingRow()["options"] as Record<string, unknown> });
    }
  }

  /** The one home of the embedding model: the `embedding` seam, read by the tools, the recall, the journal and the drain alike. */
  embeddingRow(): Record<string, unknown> {
    const model = this.embedder ?? "none";
    return {
      id: "embedding",
      module: `${REPO_PLUGINS}/plugin-seams/src/Embedding.ts`,
      options: { model },
    };
  }

  get embedding(): MemoryEmbedding | null {
    return this.embedder === null ? null : MemoryEmbeddingSchema.parse({ model: this.embedder });
  }

  /** The fake provider `id`'s binding, built: what its script and its embedder recorded. */
  binding(id: string): FakeBinding {
    const entry = this.live.root.providers.get(id) as IBindingProviderEntry | undefined;
    if (entry === undefined) {
      throw new Error(`no provider ${id}`);
    }
    return entry.factory() as FakeBinding;
  }

  /** The session's graph and what the agent may reach of facts, as the type says. */
  override agentSource(): IAgentSource {
    return new StaticAgentSource(async (_session, config, commit) => {
      const graph = graphKind("chat")?.graphFor?.(config) ?? null;
      const agent = await this.agentFor(this.plan, { commit, graph, settings: { operations: this.operations } as never });
      agent.onEvent((event) => this.between(event));
      return builtAgent(agent, { definition: this.access === null ? {} : { memory_access: this.access } });
    });
  }

  override hostOptions(): Partial<HostOptions> {
    // the host acts in the scenario's tenant: its access policy is bound to the host tenant, so a session of another tenant is not viewable by it
    return { searchTimeoutSeconds: 5, tenant: this.hostTenant };
  }

  /** Open a session of `owner` in `tenant`; the type `chat` is made, with the scenario's memory settings, on the first. */
  async openNamed(name: string, owner: string, tenant: string): Promise<void> {
    const env = this.env ?? (await this.openEnv());
    // a type of the scenario's own: on a shared database no scenario inherits another's settings
    if ((await env.uow.sessionTypes.get(this.type)) === null) {
      await env.uow.sessionTypes.add(newSessionType({ code: this.type, name: "Chat" }));
    }
    const seeded = await seedSession(env.uow, { ownerId: owner, tenant, agentRef: "worker", sessionType: this.type });
    if ((await env.uow.sessionTypes.latestSettings(this.type)) === null) {
      await env.uow.sessionTypes.addSettings(
        newSessionTypeSettings({
          sessionType: this.type,
          version: 1,
          config: { operations: this.typeOperations() } as never,
          runtime: { graph: "chat", harness: null },
        }),
      );
    }
    await env.uow.commit();
    this.named.set(name, { id: seeded.session.id, owner, tenant });
  }

  /**
   * The type's `operations`: the scenario's memory settings with the resolution judge it names (the type's `memory.resolve`
   * executor), and the turn summary when `summaries` asks for it.
   */
  typeOperations(summaries = false): Record<string, unknown> {
    const memory = this.memory ?? {};
    const operations = (memory["operations"] ?? {}) as Record<string, Record<string, unknown>>;
    const judged =
      this.resolver === null ? memory : { ...memory, operations: { ...operations, resolve: { ...operations["resolve"], executors: [{ endpoint: "chat", model: this.resolver }] } } };
    return { memory: judged, ...(summaries ? { summaries: { operations: { turn: { enabled: true } } } } : {}) };
  }

  sessionOf(name: string): IScenarioSession {
    const found = this.named.get(name);
    if (found === undefined) {
      throw new Error(`no session ${name}: add 'When "ann" opens the session "${name}"'`);
    }
    return found;
  }

  async say(name: string, text: string): Promise<void> {
    const one = this.sessionOf(name);
    // the host's policy is bound to the scenario's tenant: a session of another tenant is driven with a policy of its own tenant
    const env = one.tenant === this.hostTenant ? this.sessionEnv : { ...this.sessionEnv, access: new OwnerOnly(one.tenant) };
    const out = await generate(env, { caller: AiCallerSchema.parse({ id: one.owner }), sessionId: one.id, message: text });
    await this.sessionEnv.uow.commit();
    this.outputs.push(out);
  }

  async factsOf(name: string, all = false): Promise<SessionMemory[]> {
    const id = this.sessionOf(name).id;
    const found = [...(all ? await this.sessionEnv.uow.memories.ofSession(id) : await this.sessionEnv.uow.memories.active(id))];
    await this.sessionEnv.uow.commit();
    return found;
  }

  async drain(): Promise<DrainOutcome> {
    const embedding = this.embedding;
    if (embedding === null) {
      throw new Error("no embedder: add 'the memory embedder is \"fake:embed\"'");
    }
    this.drained = await drainMemoryEmbedding(this.sessionEnv, embedding);
    return this.drained;
  }
}

export const memorySteps = new StepRegistry<MemoryWorld>();
const steps = memorySteps;
memorySteps.use(fullLoopSteps as unknown as StepRegistry<MemoryWorld>);
void REPO_PLUGINS;

// ── the deployment ──

steps.step("the chat sessions keep memory as:", (world: MemoryWorld, yaml: string) => {
  world.memory = Bun.YAML.parse(yaml) as Record<string, unknown>;
});

steps.step("the agent may reach the facts of the tenant as:", (world: MemoryWorld, yaml: string) => {
  world.access = Bun.YAML.parse(yaml) as Record<string, unknown>;
});

steps.step("the host acts in the tenant {string}", (world: MemoryWorld, tenant: string) => {
  world.hostTenant = world.fill(tenant);
});

steps.step("the memory embedder is {string}", async (world: MemoryWorld, model: string) => {
  await world.useEmbedder(model);
});

steps.step("the side call {string} runs on {string}", (world: MemoryWorld, operation: string, model: string) => {
  world.sideModels[operation] = model;
});

// ── sessions ──

steps.step("{string} opens the session {string}", async (world: MemoryWorld, owner: string, name: string) => {
  await world.openNamed(name, owner, world.tenant);
});

steps.step("{string} opens the session {string} in the tenant {string}", async (world: MemoryWorld, owner: string, name: string, tenant: string) => {
  await world.openNamed(name, owner, `${tenant}-${world.tenant}`);
});

steps.step("the session {string} is told {string}", async (world: MemoryWorld, name: string, text: string) => {
  await world.say(name, text);
});

steps.step("the turn ended as {string}", (world: MemoryWorld, state: string) => {
  expect<string>(world.outputs[world.outputs.length - 1]!.turn.state).toBe(state);
});

// ── facts ──

steps.step("the session {string} holds {int} facts", async (world: MemoryWorld, name: string, count: number) => {
  const facts = await world.factsOf(name);
  expect(facts.map((fact) => fact.statement), `the facts of ${name}`).toHaveLength(count);
});

steps.step("the session {string} holds the fact {string}", async (world: MemoryWorld, name: string, statement: string) => {
  const facts = await world.factsOf(name);
  expect(facts.map((fact) => fact.statement)).toContain(statement);
});

steps.step("the fact {string} of the session {string} is tagged {string}", async (world: MemoryWorld, statement: string, name: string, tag: string) => {
  const fact = (await world.factsOf(name)).find((one) => one.statement === statement);
  expect(fact, `no fact ${statement}`).toBeDefined();
  expect(fact!.tags).toContain(tag);
});

steps.step("the fact {string} of the session {string} has {string}", async (world: MemoryWorld, statement: string, name: string, what: string) => {
  const fact = (await world.factsOf(name)).find((one) => one.statement === statement);
  expect(fact, `no fact ${statement}`).toBeDefined();
  const vectors = await world.sessionEnv.uow.vectors.ofOwner("memory_fact", fact!.id);
  await world.sessionEnv.uow.commit();
  if (what === "a vector") {
    expect(vectors).toHaveLength(1);
    expect(vectors[0]!.vector).toHaveLength(1024);
    expect(vectors[0]!.dimensions).toBe(1024);
  } else if (what === "no vector") {
    expect(vectors).toHaveLength(0);
  } else {
    throw new Error(`unknown ${what}`);
  }
});

steps.step("the embedder runs", async (world: MemoryWorld) => {
  await world.drain();
});

steps.step("the embedder embedded {int} facts", (world: MemoryWorld, count: number) => {
  // a shared database may hold the facts of another scenario that were never embedded: the embedder takes those too
  expect(world.drained?.embedded).toBeGreaterThanOrEqual(count);
});

steps.step("the embedder gave up on {int} facts", (world: MemoryWorld, count: number) => {
  expect(world.drained?.givenUp).toBeGreaterThanOrEqual(count);
});

steps.step("the embedding model of {string} is down", (world: MemoryWorld, provider: string) => {
  world.binding(provider).embedding.failing = true;
});

steps.step("the embedding model of {string} is up again", (world: MemoryWorld, provider: string) => {
  world.binding(provider).embedding.failing = false;
});

// ── what the models were asked ──

/** The requests a scripted provider's model got, as text. */
function requests(world: MemoryWorld, provider: string): string[] {
  return world.binding(provider).scripted.requests.map((request) => textOfRequest(request));
}

steps.step("the provider {string} was asked {int} times", (world: MemoryWorld, provider: string, count: number) => {
  expect(requests(world, provider)).toHaveLength(count);
});

steps.step("the last request to {string} contains {string}", (world: MemoryWorld, provider: string, text: string) => {
  const all = requests(world, provider);
  expect(all[all.length - 1] ?? "", `the requests were:\n${all.join("\n---\n")}`).toContain(text);
});

steps.step("the last request to {string} does not contain {string}", (world: MemoryWorld, provider: string, text: string) => {
  const all = requests(world, provider);
  expect(all[all.length - 1] ?? "").not.toContain(text);
});

steps.step("no request to {string} contains {string}", (world: MemoryWorld, provider: string, text: string) => {
  expect(requests(world, provider).filter((request) => request.includes(text))).toEqual([]);
});

steps.step("the answer of turn {int} is {string}", (world: MemoryWorld, number: number, text: string) => {
  const output = world.outputs[number - 1]!;
  void aiMessageText;
  expect(JSON.stringify(output)).toContain(text);
});

steps.step("the memory resolution judge is {string}", (world: MemoryWorld, model: string) => {
  world.resolver = model;
});

// ── more of what a person does ──

steps.step("the kernel is rebooted over the same store", async (world: MemoryWorld) => {
  await world.reboot("plugins.yaml");
  await world.openEnv();
});

steps.step("{string} regenerates the first answer of the session {string}", async (world: MemoryWorld, owner: string, name: string) => {
  const one = world.sessionOf(name);
  const first = world.outputs.find((out) => out.turn.sessionId === one.id)!;
  const out = await regenerate(world.sessionEnv, { caller: AiCallerSchema.parse({ id: owner }), sessionId: one.id, turnId: first.turn.id });
  await world.sessionEnv.uow.commit();
  world.outputs.push(out as never);
});

steps.step("{string} deletes the session {string}", async (world: MemoryWorld, owner: string, name: string) => {
  const one = world.sessionOf(name);
  await deleteSession(world.sessionEnv, { caller: AiCallerSchema.parse({ id: owner }), sessionId: one.id });
  await world.sessionEnv.uow.commit();
});

steps.step("{string} forgets the fact {string} of the session {string} everywhere", async (world: MemoryWorld, owner: string, statement: string, name: string) => {
  const one = world.sessionOf(name);
  const fact = (await world.factsOf(name)).find((found) => found.statement === statement);
  expect(fact, `no fact ${statement}`).toBeDefined();
  await removeSessionMemory(world.sessionEnv, { caller: AiCallerSchema.parse({ id: owner }), sessionId: one.id, memoryId: fact!.id, everywhere: true });
  await world.sessionEnv.uow.commit();
});

steps.step("the tenant holds {int} facts in all", async (world: MemoryWorld, count: number) => {
  const page = await world.sessionEnv.uow.memories.page(world.tenant, { limit: 1000 });
  await world.sessionEnv.uow.commit();
  expect(page.map((fact) => fact.statement)).toHaveLength(count);
});

steps.step("the tenant holds {int} facts with a vector", async (world: MemoryWorld, count: number) => {
  const page = await world.sessionEnv.uow.memories.page(world.tenant, { limit: 1000 });
  await world.sessionEnv.uow.commit();
  const have = await world.sessionEnv.uow.vectors.ownersWithVectors("memory_fact", page.map((fact) => fact.id));
  await world.sessionEnv.uow.commit();
  expect(have.size).toBe(count);
});

steps.step("the facts {string} of the session {string} and {string} of the session {string} are one cluster", async (world: MemoryWorld, one: string, first: string, other: string, second: string) => {
  const a = (await world.factsOf(first, true)).find((fact) => fact.statement === one);
  const b = (await world.factsOf(second, true)).find((fact) => fact.statement === other);
  expect(a?.clusterId).not.toBeNull();
  expect(a?.clusterId).toBe(b?.clusterId);
});

steps.step("the fact {string} of the session {string} is superseded", async (world: MemoryWorld, statement: string, name: string) => {
  const fact = (await world.factsOf(name, true)).find((one) => one.statement === statement);
  expect(fact, `no fact ${statement}`).toBeDefined();
  expect(fact!.supersededBy).not.toBeNull();
});

steps.step("the fact {string} of the session {string} is not superseded", async (world: MemoryWorld, statement: string, name: string) => {
  const fact = (await world.factsOf(name, true)).find((one) => one.statement === statement);
  expect(fact, `no fact ${statement}`).toBeDefined();
  expect(fact!.supersededBy).toBeNull();
});

/** What the tenant's search finds for `owner` asking `text`, as statements (the service every host search goes through). */
async function searched(world: MemoryWorld, owner: string, text: string, tenant: string): Promise<string[]> {
  // the host's policy is bound to the scenario's tenant: a search of another tenant runs under that tenant's own policy
  const env = tenant === world.hostTenant ? world.sessionEnv : { ...world.sessionEnv, access: new OwnerOnly(tenant) };
  const found = await searchSessionMemory(env, {
    tenant,
    caller: AiCallerSchema.parse({ id: owner }),
    audience: MemoryAudienceSchema.parse({ ownerId: owner }),
    query: MemoryQuerySchema.parse({ match: MemoryMatchSchema.parse({ text }), limit: 20 }),
    embedding: world.embedding,
  });
  await world.sessionEnv.uow.commit();
  return found.hits.map((hit) => hit.memory.statement);
}

steps.step("{string} searching the tenant for {string} finds {string}", async (world: MemoryWorld, owner: string, text: string, statement: string) => {
  expect(await searched(world, owner, text, world.tenant)).toContain(statement);
});

steps.step("{string} searching the tenant for {string} finds nothing", async (world: MemoryWorld, owner: string, text: string) => {
  expect(await searched(world, owner, text, world.tenant)).toEqual([]);
});


steps.step("what the last request to {string} shows of {string} is {string}", (world: MemoryWorld, provider: string, statement: string, shown: string) => {
  const all = requests(world, provider);
  const last = all[all.length - 1] ?? "";
  expect(shown === "given" ? last.includes(statement) : !last.includes(statement), `the request was:\n${last}`).toBe(true);
});

steps.step("{string} searching the tenant {string} for {string} finds something", async (world: MemoryWorld, owner: string, tenant: string, text: string) => {
  expect((await searched(world, owner, text, `${tenant}-${world.tenant}`)).length).toBeGreaterThan(0);
});

steps.step("{string} searching the tenant {string} for {string} finds nothing", async (world: MemoryWorld, owner: string, tenant: string, text: string) => {
  expect(await searched(world, owner, text, `${tenant}-${world.tenant}`)).toEqual([]);
});

steps.step("the memory has no embedder", async (world: MemoryWorld) => {
  await world.useEmbedder(null);
});

steps.step("a search by {string} for {string} is not semantic and finds {string}", async (world: MemoryWorld, owner: string, text: string, statement: string) => {
  const found = await searchSessionMemory(world.sessionEnv, {
    tenant: world.tenant,
    caller: AiCallerSchema.parse({ id: owner }),
    audience: MemoryAudienceSchema.parse({ ownerId: owner }),
    query: MemoryQuerySchema.parse({ match: MemoryMatchSchema.parse({ text }), limit: 20 }),
    embedding: world.embedding,
  });
  await world.sessionEnv.uow.commit();
  expect(found.semantic).toBe(false);
  expect(found.hits.map((hit) => hit.memory.statement)).toContain(statement);
});

// ── the trace ──

steps.step("{string} explains the session {string} from its stored data", async (world: MemoryWorld, owner: string, name: string) => {
  const caller = AiCallerSchema.parse({ id: owner });
  world.trace = await buildSessionTrace({ env: world.sessionEnv, caller, provenanceOf: world.provenanceOf }, world.sessionOf(name).id);
  await world.sessionEnv.uow.commit();
  world.rendered = renderSessionTrace(world.trace);
});

steps.step("the trace shows memory recalled {string}", (world: MemoryWorld, statement: string) => {
  const facts = world.nodes(TraceKind.MemoryRecalled).flatMap((node) => node.data["facts"] as { statement: string }[]);
  expect(facts.map((fact) => fact.statement), world.rendered).toContain(statement);
});

steps.step("the trace shows no memory recalled", (world: MemoryWorld) => {
  const facts = world.nodes(TraceKind.MemoryRecalled).flatMap((node) => node.data["facts"] as unknown[]);
  expect(facts, world.rendered).toEqual([]);
});

steps.step("the trace shows {int} facts extracted by {string}, {int} kept", (world: MemoryWorld, found: number, model: string, kept: number) => {
  const nodes = world.nodes(TraceKind.MemoryExtracted);
  expect(nodes, world.rendered).toHaveLength(1);
  expect((nodes[0]!.data["found"] as unknown[]).length).toBe(found);
  expect(nodes[0]!.data["model"]).toBe(model);
  expect((nodes[0]!.data["kept"] as unknown[]).length).toBe(kept);
});

steps.step("the trace has no problems about memory", (world: MemoryWorld) => {
  expect(world.trace?.problems, world.rendered).toEqual([]);
});

steps.step("the last request to {string} holds {int} recalled facts", (world: MemoryWorld, provider: string, count: number) => {
  const all = requests(world, provider);
  const last = all[all.length - 1] ?? "";
  expect(last.split("\n").filter((line) => line.startsWith("- (")), `the request was:\n${last}`).toHaveLength(count);
});

steps.step("the tool {string} is among the registry's tools", (world: MemoryWorld, id: string) => {
  expect(world.live.root.tools.ids()).toContain(id);
});

steps.step("the facts given up on are queued again", async (world: MemoryWorld) => {
  await requeueMemories(world.sessionEnv, world.embedder!, world.tenant);
  await world.sessionEnv.uow.commit();
});
