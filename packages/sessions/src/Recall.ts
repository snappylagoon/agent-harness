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


export const MAX_QUERY_CHARS = 4000;
export const TAG_BOOST = 0.1;
const NOTHING_ELSE = MemoryScopeSchema.parse({ sessionIds: [] });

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
  return weighed.sort((a, b) => -(a[1] ?? -1.0) - -(b[1] ?? -1.0));
}

export function recallFloorOf(policy: RecallPolicy, semantic: boolean, model: string | null | undefined): number {
  if (policy.minRelevance !== null) {
    return policy.minRelevance;
  }
  return semantic ? meaningFloorOf(model) : DEFAULT_MIN_RELEVANCE.words;
}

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
  readonly handed?: ReadonlySet<string> | readonly string[];
  readonly access?: MemoryAccessSpec | null;
  readonly boostTags?: Iterable<string>;
};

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
        limit: Math.min(100, policy.candidates * 2),
      }),
      embedding: host.embedding,
      timeout: host.timeout,
      ownSessionId: session.id,
    });
    inContext = new Set(
      handed.size > 0
        ? (await env.uow.memories.active(session.id))
            .filter((memory) => handed.has(memory.sourceTurnId))
            .map((memory) => normalStatement(memory.statement))
        : [],
    );
  } catch (error) {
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
