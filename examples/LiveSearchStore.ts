import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { createHost } from "@agent-harness/host";
import { AiCallerSchema, AiRole, aiMessageFromText } from "@agent-harness/core";
import {
  MemoryAudienceSchema,
  MemoryMatchSchema,
  MemoryQuerySchema,
  edgeOwnerId,
  newEmbeddingJob,
  newSession,
  newSessionMemory,
  newSessionTimeline,
  newSessionTurn,
  newSessionTurnSummary,
  newSessionType,
  newSessionTypeSettings,
  sessionMessageOf,
  SessionTurnState,
  turnEdgesOf,
  VectorOwnerKind,
} from "@agent-harness/sessions";
import { searchSessionHistory, searchSessionMemory } from "@agent-harness/sessions/services";

// Live drain and search: a small libSQL store in a temp folder with facts, turn edges and turn summaries, drained by a
// real embedding model, then searched by meaning with queries that share no word with what they must find.
// Usage: bun examples/LiveSearchStore.ts <provider:model> [dimensions]
const model = process.argv[2] ?? "ollama:nomic-embed-text:latest";
const dimensions = process.argv[3] ? Number(process.argv[3]) : undefined;
const tenant = "acme";
const caller = AiCallerSchema.parse({ id: "ann" });

const dir = mkdtempSync(join(tmpdir(), "live-search-"));
// the host opens the store, the model providers and the embedding model; the store is seeded and searched through its env
const host = await createHost({
  plugins: [
    { id: "clock", module: "@agent-harness/plugin-clock/System" },
    { id: "storage", module: "@agent-harness/plugin-storage/Storage", options: { url: `libsql:${join(dir, "live.db").replaceAll("\\", "/")}` } },
    { id: "models", module: "@agent-harness/plugin-models/Catalogue" },
    { id: "bedrock", module: "@agent-harness/plugin-providers/Bedrock" },
    { id: "ollama", module: "@agent-harness/plugin-providers/Ollama" },
  ],
  baseUrl: import.meta.url,
  tenant,
  embedding: { model, ...(dimensions ? { dimensions } : {}) },
  seedSessionTypes: false,
});
const env = await host.env();
const uow = env.uow;
await uow.sessionTypes.add(newSessionType({ code: "chat", name: "Chat" }));
// facts are found across sessions only when the type shares them: "owner" shares one person's facts across that person's sessions
await uow.sessionTypes.addSettings(
  newSessionTypeSettings({ sessionType: "chat", version: 1, config: { operations: { memory: { options: { visibility: "owner" } } } } as never, runtime: { graph: "chat", harness: null } }),
);

type Turn = { ask: string; answer: string; summary?: string };
const sessionsData: Record<string, Turn[]> = {
  pets: [
    {
      ask: "My dog keeps barking at the mailman every morning, what can I do?",
      answer: "Reward calm behaviour with treats and block the view of the street from the front window.",
      summary: "The user's dog barks at the mailman; advice was positive reinforcement and blocking the window view.",
    },
    { ask: "Which vegetables are safe as snacks for him?", answer: "Carrots, cucumber and green beans are fine; avoid onions and grapes." },
  ],
  infra: [
    {
      ask: "Our Postgres pool is exhausted whenever the batch job starts.",
      answer: "Cap the batch concurrency to the pool size and add a statement timeout.",
      summary: "Pool exhaustion in Postgres at batch start; fix was to cap batch concurrency and add a statement timeout.",
    },
    {
      ask: "Should we leave Kubernetes and run plain virtual machines to cut cost?",
      answer: "For three small services it is cheaper, but you lose autoscaling and rolling deploys.",
      summary: "Debated moving deployments off Kubernetes to plain VMs to save money, trading away autoscaling and rolling deploys.",
    },
  ],
  trip: [{ ask: "Plan three days in Lisbon for me, I love pastries and old trams.", answer: "Day one: Alfama and tram 28, then pasteis de nata at a bakery in Belem." }],
};
const facts = [
  { session: "infra", kind: "fact", statement: "The customer pays invoices by wire transfer on the first Monday of every month." },
  { session: "pets", kind: "preference", statement: "The user prefers reward-based training and never wants shock collars." },
  { session: "trip", kind: "fact", statement: "The user is vegetarian and allergic to shellfish." },
];

const ids = new Map<string, { sessionId: string; timelineId: string; turns: { turnId: string }[] }>();
let when = Date.UTC(2026, 10, 1, 9);
for (const [name, turns] of Object.entries(sessionsData)) {
  const session = newSession({ agentRef: "agent", sessionType: "chat", ownerId: "ann", tenant });
  await uow.sessions.add(session);
  const timeline = newSessionTimeline({ sessionId: session.id });
  await uow.timelines.add(timeline);
  session.activeTimelineId = timeline.id;
  await uow.sessions.save(session);
  const turnIds: { turnId: string }[] = [];
  for (const [index, one] of turns.entries()) {
    when += 3_600_000;
    const turn = newSessionTurn({ sessionId: session.id, originTimelineId: timeline.id, depth: index, tenant, state: SessionTurnState.FinalAnswer, startedAt: new Date(when) });
    await uow.turns.add(turn);
    await uow.timelines.append({ timelineId: timeline.id, turnId: turn.id, depth: index });
    const a = `${turn.id}-u`;
    const b = `${turn.id}-a`;
    await uow.messages.append(sessionMessageOf(turn.id, 0, aiMessageFromText(AiRole.USER, one.ask, { id: a })));
    await uow.messages.append(sessionMessageOf(turn.id, 1, aiMessageFromText(AiRole.ASSISTANT, one.answer, { id: b })));
    const edges = turnEdgesOf({ turnId: turn.id, sessionId: session.id, tenant }, { role: AiRole.USER.value, messageId: a }, { role: AiRole.ASSISTANT.value, messageId: b });
    for (const edge of edges) {
      await uow.edges.add(edge);
      await uow.embeddingJobs.enqueue(newEmbeddingJob({ ownerKind: VectorOwnerKind.Edge, ownerId: edgeOwnerId(edge.turnId, edge.edge), tenant, model }));
    }
    if (one.summary) {
      const summary = newSessionTurnSummary({ turnId: turn.id, timelineId: timeline.id, sessionId: session.id, tenant, content: one.summary, producedBy: "live" });
      await uow.summaries.addTurnSummary(summary);
      await uow.embeddingJobs.enqueue(newEmbeddingJob({ ownerKind: VectorOwnerKind.TurnSummary, ownerId: summary.id, tenant, model }));
    }
    turnIds.push({ turnId: turn.id });
  }
  ids.set(name, { sessionId: session.id, timelineId: timeline.id, turns: turnIds });
}
for (const fact of facts) {
  const home = ids.get(fact.session)!;
  const session = (await uow.sessions.get(home.sessionId))!;
  await uow.memories.add(
    newSessionMemory({
      sessionId: home.sessionId,
      timelineId: home.timelineId,
      sourceTurnId: home.turns[0]!.turnId,
      kind: fact.kind,
      statement: fact.statement,
      tenant,
      agentRef: session.agentRef,
      sessionType: session.sessionType,
      ownerId: "ann",
    }),
  );
}
await uow.commit();

const client = host.client;
const calls: { n: number; ms: number }[] = [];
const embed = client.embed.bind(client);
(client as { embed: unknown }).embed = (...args: Parameters<typeof embed>) => {
  const started = performance.now();
  const call = embed(...args);
  void Promise.resolve(call).then(() => calls.push({ n: Array.isArray(args[1]) ? args[1].length : 1, ms: Math.round(performance.now() - started) }));
  return call;
};
const embedding = host.embedding()!;
const started = performance.now();
const outcome = (await host.drain())!;
const { byKind, ...totals } = outcome;
console.log("-- drain", JSON.stringify({ ms: Math.round(performance.now() - started), ...totals }));
console.log("-- drain byKind", JSON.stringify(byKind));
console.log("-- embed calls (inputs, ms)", JSON.stringify(calls));

const history = async (mode: string, query: string): Promise<void> => {
  const result = await host.withEnv((one) => searchSessionHistory(one, { tenant, caller, mode, query, embedding, limit: 3 }));
  console.log(`-- session (op search) ${mode} :: ${query}`);
  console.log(`   semantic=${result.semantic} hits=${result.hits.length}`);
  for (const hit of result.hits) console.log(`   ${hit.relevance.toFixed(3)} ${hit.kind}/${hit.edge ?? "-"} sem=${hit.semantic} :: ${hit.snippet.slice(0, 90)}`);
};
const memory = async (mode: string, query: string): Promise<void> => {
  const result = await host.withEnv((one) => searchSessionMemory(one, {
    tenant,
    caller,
    audience: MemoryAudienceSchema.parse({ ownerId: "ann" }),
    query: MemoryQuerySchema.parse({ match: MemoryMatchSchema.parse({ text: query, mode }), limit: 3 }),
    embedding,
  }));
  console.log(`-- memory (op search) ${mode} :: ${query}`);
  console.log(`   semantic=${result.semantic} hits=${result.hits.length}`);
  for (const hit of result.hits) console.log(`   rel=${hit.relevance?.toFixed(3)} sim=${hit.similarity?.toFixed(3)} :: ${hit.memory.statement.slice(0, 90)}`);
};
for (const query of ["a canine making noise at the postal worker", "the database ran out of connections under load", "migrating off container orchestration to save money"]) {
  for (const mode of ["keyword", "semantic", "hybrid"]) await history(mode, query);
}
for (const query of ["how does the client settle what it owes", "dietary restrictions and medical sensitivities", "no electric punishment devices for animals"]) {
  for (const mode of ["keyword", "semantic", "hybrid"]) await memory(mode, query);
}
await host.dispose();
process.exit(0);
