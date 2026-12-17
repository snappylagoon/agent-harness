import { AiRecallSchema } from "@agent-harness/agent/records/Recall";
import type { AiRecall, AiRecallCandidate } from "@agent-harness/agent/records/Recall";
import { type AiCaller, OPERATIONS, aiMessageModelText, type AiMessage, normalStatement } from "@agent-harness/core";
import { graphKind } from "./graphs";
import { MemoryAudienceSchema, MemoryMatchSchema, MemoryQuerySchema, MemoryScopeSchema, memorySearchHost } from "./MemoryQuery";
import type { MemoryAccessSpec, MemoryHit } from "./MemoryQuery";
import type { Session } from "./records/Session";
import type { SessionConfig, SessionRuntime } from "./records/Settings";
import { meaningFloorOf } from "./search/RelevanceFloors";
import { DEFAULT_MIN_RELEVANCE, searchSessionMemory } from "./services/SessionMemory";
import type { SessionEnv } from "./services/Support";
import { memoryRecall } from "./SettingsLadder";
import type { RecallPolicy } from "./SettingsLadder";

/**
 * Recall's first two stages, on the session side (specs/session-memory-search, A10): the query and the gate.
 *
 *     const recall = await recallCandidates(env, session, policy, message, { caller, handed, access });
 *     agent.request(message, { recall });          // the candidates, on the turn's context: never a message
 *
 * While a turn's context is prepared, the session side, which has the store and makes no model call for a turn, finds what
 * the turn might be given: `searchSessionMemory` with the incoming message as `text`, over the session's own facts
 * (whatever their visibility: `ownSessionId`) and, when the type's `recall.sources` is `tenant` and the agent's spec allows
 * it (`memoryAccess.recall`), the spec's scope too. The gate is cheap and has no model: below `recall.minRelevance` goes (a
 * coding turn first adds `TAG_BOOST` to the facts tagged with one of its repositories), a statement a fact of a turn in the
 * history the turn is handed holds goes (it is in context already), and what is left is cut to `recall.candidates`. The
 * search has already collapsed a statement several sessions hold into one hit (`collapse`), so the judge never sees one
 * statement twice. The graph's `MemoryRecall` node judges them and injects what fits (`agent/default/nodes/MemoryRecall.ts`).
 *
 * Nothing here fails a turn: a message with no text recalls nothing (null), and a query that fails is recorded on the
 * candidates (`AiRecall.error`), so the node says why in its `memory.recall` run and injects nothing.
 */

/** Of the message a query is made of: what a long paste is cut to. */
export const MAX_QUERY_CHARS = 4000;
/** What a fact tagged with one of the turn's repositories gains in relevance, before the gate and judge. */
export const TAG_BOOST = 0.1;
/** A scope that names no session: only the session's own facts are found. */
const NOTHING_ELSE = MemoryScopeSchema.parse({ sessionIds: [] });

/**
 * The hits with their relevance as recall weighs it: `TAG_BOOST` more (at most 1) for a fact holding one of `tags` (a
 * coding turn's repositories), best first, the search's order among equals. Never a filter: a fact without the tags keeps
 * its place among the rest, and goes only where the gate would drop it anyway.
 */
export function boosted(hits: readonly MemoryHit[], tags: Iterable<string>): [MemoryHit, number | null][] {
  const wanted = new Set(tags);
  if (wanted.size === 0) {
    return hits.map((hit): [MemoryHit, number | null] => [hit, hit.relevance]);
  }
  const weighed = hits.map((hit): [MemoryHit, number | null] => [
    hit,
    hit.relevance !== null && hit.memory.tags.some((tag) => wanted.has(tag))
      ? Math.min(1.0, hit.relevance + TAG_BOOST)
      : hit.relevance,
  ]);
  // a stable sort: the search's order among equals
  return weighed.sort((a, b) => -(a[1] ?? -1.0) - -(b[1] ?? -1.0));
}

/**
 * The relevance a recalled fact needs: the policy's own `minRelevance` when it sets one, else the floor `memory` (op `search`) uses
 * (the embedding model's when the query was embedded, the words' otherwise).
 */
export function recallFloorOf(policy: RecallPolicy, semantic: boolean, model: string | null | undefined): number {
  if (policy.minRelevance !== null) {
    return policy.minRelevance;
  }
  return semantic ? meaningFloorOf(model) : DEFAULT_MIN_RELEVANCE.words;
}

/** What the session recalls, or null: recall off, or a session graph that keeps no memory. */
export function recallPolicy(config: SessionConfig, runtime: SessionRuntime | null | undefined): RecallPolicy | null {
  const kind = runtime !== null && runtime !== undefined ? graphKind(runtime.graph) : null;
  if (kind === null || !kind.allows.has(OPERATIONS["memory.recall"].id)) {
    return null;
  }
  const policy = memoryRecall(config);
  return policy.enabled ? policy : null;
}

export type RecallOptions = {
  readonly caller: AiCaller;
  /** The turns whose messages the turn is handed (their facts are in context already). */
  readonly handed?: ReadonlySet<string> | readonly string[];
  /** The agent's spec's. */
  readonly access?: MemoryAccessSpec | null;
  /** A coding turn's `repo:` tags rank the facts holding one higher (`boosted`). */
  readonly boostTags?: Iterable<string>;
};

/** The candidates for a turn of `session` asked `message`, gated; null when the message has no text. */
export async function recallCandidates(
  env: SessionEnv,
  session: Session,
  policy: RecallPolicy,
  message: string | AiMessage,
  options: RecallOptions,
): Promise<AiRecall | null> {
  const text = (typeof message === "string" ? message : aiMessageModelText(message)).trim();
  if (text === "") {
    return null;
  }
  const handed = new Set(options.handed ?? []);
  const access = options.access ?? null;
  const wider = policy.sources === "tenant" && access !== null && access.recall;
  const host = memorySearchHost(env.memory ?? { client: env.client });
  let found: Awaited<ReturnType<typeof searchSessionMemory>>;
  let inContext: Set<string>;
  try {
    found = await searchSessionMemory(env, {
      tenant: session.tenant,
      caller: options.caller,
      audience: MemoryAudienceSchema.parse({ ownerId: session.ownerId }),
      query: MemoryQuerySchema.parse({
        scope: wider && access !== null ? access.scope : NOTHING_ELSE,
        match: MemoryMatchSchema.parse({ text: text.slice(0, MAX_QUERY_CHARS) }),
        // the gate drops some: ask for more than it keeps
        limit: Math.min(100, policy.candidates * 2),
      }),
      embedding: host.embedding,
      timeout: host.timeout,
      ownSessionId: session.id,
    });
    // what the handed turns' facts say: in context already, however many sessions hold it too
    inContext = new Set(
      handed.size > 0
        ? (await env.uow.memories.active(session.id))
            .filter((memory) => handed.has(memory.sourceTurnId))
            .map((memory) => normalStatement(memory.statement))
        : [],
    );
  } catch (error) {
    // a recall that cannot be made costs the turn its memory, never the turn
    console.warn(`recall for session ${session.id} failed`, error);
    const code = (error as { code?: unknown } | null)?.code;
    const named = typeof code === "string" && code !== "" ? code : error instanceof Error ? error.name : typeof error;
    return AiRecallSchema.parse({ error: `query: ${named}` });
  }
  const floor = recallFloorOf(policy, found.semantic, host.embedding?.model);
  const kept: AiRecallCandidate[] = [];
  for (const [hit, relevance] of boosted(found.hits, options.boostTags ?? [])) {
    const memory = hit.memory;
    if (relevance !== null && relevance < floor) {
      continue;
    }
    if (handed.has(memory.sourceTurnId) || inContext.has(normalStatement(memory.statement))) {
      continue;
    }
    kept.push({ id: String(memory.id), kind: memory.kind, statement: memory.statement, relevance });
    if (kept.length >= policy.candidates) {
      break;
    }
  }
  return AiRecallSchema.parse({ candidates: kept });
}
