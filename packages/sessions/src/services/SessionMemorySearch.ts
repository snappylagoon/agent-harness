import type { AiCaller } from "@agent-harness/core/Authoring";
import { AiEmbeddingPurpose } from "@agent-harness/core/Authoring";
import { isAiCallError } from "@agent-harness/core/Authoring";
import type { AiCallError, AiUsage } from "@agent-harness/core/Authoring";
import { allowed, SessionAction } from "../Access";
import { factPath, globRegExp } from "../search/Glob";
import { compileGrep, DEFAULT_SCAN_BUDGET, grepScan } from "../search/Grep";
import type { ScanBudget, SearchBound } from "../search/Grep";
import { checkedSearchMode, SearchMode } from "../search/Modes";
import { SCAN_BOUND } from "../search/Rank";
import { queryTerms } from "../search/Terms";
import { NO_DISTINCTIVE_WORDS } from "./SessionHistorySearch";
import { SessionForbidden } from "../Errors";
import { collapse, DEFAULT_SEARCH_TIMEOUT_SECONDS, narrow, MemoryAudienceSchema, MemoryMatchSchema, MemoryQuerySchema, MemoryScopeSchema } from "../MemoryQuery";
import type { MemoryAccessSpec, MemoryAudience, MemoryEmbedding, MemoryHit, MemoryMatch, MemoryQuery, MemoryScope, MemorySearchResult } from "../MemoryQuery";
import { visibleTypes } from "./SessionMemoryForget";
import { DEFAULT_MEANING_FLOOR, meaningFloorOf } from "../search/RelevanceFloors";
import type { SessionEnv } from "./Support";
import { invalid, requireText } from "./SessionMemoryShared";
import { outsideOf } from "./OutsideUnit";
import { TurnSpend } from "../TurnSpend";

export const MIN_FETCHED = 100;
export const MAX_FETCHED = 400;



export type SearchSessionMemoryInput = {
  readonly tenant: string;
  readonly caller: AiCaller;
  readonly audience?: MemoryAudience;
  readonly query?: MemoryQuery;
  readonly embedding?: MemoryEmbedding | null;
  readonly timeout?: number;
  readonly ownSessionId?: string | null;
  readonly scanBudget?: Partial<ScanBudget>;
  readonly minRelevance?: number | "auto" | null;
};

export const DEFAULT_MIN_RELEVANCE = { words: 0.4, meaning: DEFAULT_MEANING_FLOOR } as const;

function floorNotice(count: number, floor: number): string {
  const [noun, verb, pronoun] = count === 1 ? ["fact", "was", "it"] : ["facts", "were", "them"];
  return `${count} ${noun} below the relevance floor ${floor} ${verb} left out: ask with a lower min_relevance to see ${pronoun}`;
}

export type EmbeddingClient = {
  capabilities(modelId: string): PromiseLike<unknown>;
  embed(address: string, inputs: string | readonly string[], settings?: Record<string, unknown>): PromiseLike<unknown>;
};

type EmbedCapabilities = {
  readonly input: { readonly purposes: boolean };
  readonly output: { readonly dimensions: ReadonlySet<number> };
};

export async function embeddingSettings(
  client: EmbeddingClient,
  embedding: MemoryEmbedding,
  purpose: AiEmbeddingPurpose,
): Promise<Record<string, unknown> | AiCallError> {
  const capabilities = await client.capabilities(embedding.model);
  if (isAiCallError(capabilities)) {
    return capabilities;
  }
  const caps = capabilities as EmbedCapabilities;
  const settings: Record<string, unknown> = {};
  if (caps.input.purposes) {
    settings.purpose = purpose;
  }
  if (embedding.dimensions !== undefined && caps.output.dimensions.has(embedding.dimensions)) {
    settings.dimensions = embedding.dimensions;
  }
  return settings;
}

export async function queryVector(
  env: SessionEnv,
  embedding: MemoryEmbedding | null | undefined,
  text: string | null,
  label = "memory search",
): Promise<number[] | null> {
  if (text === null || embedding === null || embedding === undefined || env.client === null) {
    return null;
  }
  const client = env.client as unknown as EmbeddingClient;
  let result: unknown;
  try {
    // The embedding call is a network call: it runs with the unit committed and the lease free.
    const settings = await outsideOf(env.uow, async () => await embeddingSettings(client, embedding, AiEmbeddingPurpose.Query));
    if (isAiCallError(settings)) {
      console.warn(`${label}: no embedding model ${embedding.model} (${settings.code}); full text only`);
      return null;
    }
    result = await outsideOf(env.uow, async () => await client.embed(embedding.model, [text], settings));
  } catch (error) {
    console.warn(`${label}: the query could not be embedded; full text only`, error);
    return null;
  }
  if (isAiCallError(result)) {
    console.warn(`${label}: the query could not be embedded (${result.code}); full text only`);
    return null;
  }
  TurnSpend.current()?.query(embedding.model, (result as { usage?: AiUsage | null }).usage, env.clock.now());
  const parts = (result as { message: { content?: readonly { kind?: string; vector?: readonly number[] }[] } }).message
    .content;
  const vectors = (parts ?? []).filter((part) => part.kind === "embedding").map((part) => part.vector ?? []);
  const only = vectors[0];
  if (vectors.length !== 1 || only === undefined || only.length === 0) {
    console.warn(`${label}: ${embedding.model} gave no vector; full text only`);
    return null;
  }
  return [...only];
}

export async function searchSessionMemory(
  env: SessionEnv,
  input: SearchSessionMemoryInput,
): Promise<MemorySearchResult> {
  requireText("tenant", input.tenant);
  if (input.tenant === "") {
    throw invalid("tenant must not be empty");
  }
  const timeout = input.timeout ?? DEFAULT_SEARCH_TIMEOUT_SECONDS;
  if (!(timeout > 0 && timeout <= 60)) {
    throw invalid("timeout must be above 0 and at most 60 seconds");
  }
  if (!allowed(env.access, input.caller, null, SessionAction.SearchMemory)) {
    throw new SessionForbidden("memory_search_forbidden", "you may not search memory across sessions");
  }
  const bound = env.access.visibility(input.caller).tenant;
  if (bound !== null && bound !== input.tenant) {
    throw new SessionForbidden("memory_search_forbidden", "you may not search another tenant's memory");
  }
  const audience = input.audience ?? MemoryAudienceSchema.parse({});
  const query = input.query ?? MemoryQuerySchema.parse({});
  const embedding = input.embedding ?? null;
  const mode = query.match.mode === null ? null : checkedSearchMode(query.match.mode, embedding);
  const wanted = modeNeeds(mode, query.match);
  const vector =
    mode === SearchMode.Keyword || mode === SearchMode.Grep || mode === SearchMode.Glob
      ? null
      : await queryVector(env, embedding, query.match.text);
  const visible = await visibleTypes(env, input.tenant);
  if (mode === SearchMode.Grep || mode === SearchMode.Glob) {
    return await scanSessionMemory(env, input, query, mode, visible, wanted, timeout);
  }
  const limit = query.limit;
  let fetch = Math.min(MAX_FETCHED, Math.max(MIN_FETCHED, 4 * limit));
  let hits: MemoryHit[];
  let scanCut = false;
  for (;;) {
    const page = await env.uow.memories.search(
      input.tenant,
      { ...query, limit: fetch },
      audience,
      visible,
      vector,
      embedding !== null ? embedding.model : null,
      timeout,
      input.ownSessionId ?? null,
    );
    const found = page.hits;
    scanCut = page.truncated;
    hits = collapse(found);
    if (hits.length >= limit || found.length < fetch || fetch >= MAX_FETCHED) {
      break;
    }
    fetch = Math.min(MAX_FETCHED, fetch * 4);
  }
  const semantic = vector !== null;
  const text = query.match.text;
  const terms = text === null ? [] : queryTerms(text);
  const floor =
    input.minRelevance === "auto"
      ? semantic
        ? meaningFloorOf(embedding?.model)
        : DEFAULT_MIN_RELEVANCE.words
      : (input.minRelevance ?? null);
  const cut = text !== null && scanCut ? { truncated: true, bound: { reason: "scan_bound", limit: SCAN_BOUND } as SearchBound } : {};
  if (text === null || floor === null) {
    return { hits: hits.slice(0, limit), semantic, ...cut };
  }
  if (!semantic && terms.length === 0) {
    return { hits: [], semantic, notice: NO_DISTINCTIVE_WORDS, ...cut };
  }
  const kept = hits.filter((hit) => (hit.relevance ?? 0) >= floor);
  const dropped = Math.min(hits.length, limit) - kept.slice(0, limit).length;
  return { hits: kept.slice(0, limit), semantic, ...(dropped > 0 ? { notice: floorNotice(dropped, floor) } : {}), ...cut };
}

function modeNeeds(mode: SearchMode | null, match: MemoryMatch): RegExp | null {
  switch (mode) {
    case SearchMode.Grep:
      return compileGrep(match.pattern);
    case SearchMode.Glob:
      return globRegExp(match.glob);
    case SearchMode.Hybrid:
    case SearchMode.Semantic:
    case SearchMode.Keyword:
      if (match.text === null) {
        throw invalid(`the search mode ${mode} needs text`);
      }
      return null;
    case null:
      return null;
  }
}

async function scanSessionMemory(
  env: SessionEnv,
  input: SearchSessionMemoryInput,
  query: MemoryQuery,
  mode: SearchMode,
  visible: Awaited<ReturnType<typeof visibleTypes>>,
  compiled: RegExp | null,
  timeout: number,
): Promise<MemorySearchResult> {
  const reads = {
    ...query,
    match: { ...query.match, text: null, pattern: null, mode: null, glob: null },
    limit: SCAN_BOUND,
  };
  const found = (
    await env.uow.memories.search(
      input.tenant,
      reads,
      input.audience ?? MemoryAudienceSchema.parse({}),
      visible,
      null,
      null,
      timeout,
      input.ownSessionId ?? null,
    )
  ).hits;
  const budget: ScanBudget = { ...DEFAULT_SCAN_BUDGET, ...input.scanBudget };
  let stopped: SearchBound | null = null;
  let hits: MemoryHit[];
  if (mode === SearchMode.Grep) {
    const scanned = await grepScan(found, (hit) => hit.memory.statement, compiled as RegExp, budget, MAX_FETCHED);
    stopped = scanned.stopped;
    hits = scanned.matches.map(({ item }) => ({ ...item, relevance: 1 }));
    if (stopped === null && scanned.matches.length < MAX_FETCHED && found.length >= SCAN_BOUND) {
      stopped = { reason: "scan_bound", limit: SCAN_BOUND };
    }
  } else {
    const scanned = await grepScan(found, (hit) => factPath(hit.memory.id), compiled as RegExp, budget, found.length);
    hits = scanned.matches.map(({ item }) => ({ ...item, relevance: 1 }));
    stopped = scanned.stopped;
    if (stopped === null && found.length >= SCAN_BOUND) {
      stopped = { reason: "scan_bound", limit: SCAN_BOUND };
    }
  }
  return { hits: collapse(hits).slice(0, query.limit), semantic: false, truncated: stopped !== null, bound: stopped };
}

export type LookUpSessionMemoryInput = {
  readonly tenant: string;
  readonly ownerId: string;
  readonly caller: AiCaller;
  readonly access: MemoryAccessSpec;
  readonly scope?: MemoryScope;
  readonly match?: MemoryMatch;
  readonly kinds?: readonly string[] | null;
  readonly since?: Date | null;
  readonly tags?: readonly string[];
  readonly tagsMode?: "any" | "all";
  readonly limit?: number;
  readonly embedding?: MemoryEmbedding | null;
  readonly timeout?: number;
  readonly minRelevance?: number | "auto" | null;
};

export async function lookUpSessionMemory(
  env: SessionEnv,
  input: LookUpSessionMemoryInput,
): Promise<MemorySearchResult> {
  requireText("tenant", input.tenant);
  requireText("ownerId", input.ownerId);
  const scope = narrow(input.access.scope, input.scope ?? MemoryScopeSchema.parse({}));
  if (scope === null) {
    return { hits: [], semantic: false };
  }
  return searchSessionMemory(env, {
    tenant: input.tenant,
    caller: input.caller,
    audience: MemoryAudienceSchema.parse({ ownerId: input.ownerId }),
    query: MemoryQuerySchema.parse({
      scope,
      match: input.match ?? MemoryMatchSchema.parse({}),
      kinds: input.kinds ?? null,
      since: input.since ?? null,
      tags: input.tags ?? [],
      tagsMode: input.tagsMode ?? "any",
      limit: input.limit ?? 10,
    }),
    embedding: input.embedding ?? null,
    timeout: input.timeout ?? DEFAULT_SEARCH_TIMEOUT_SECONDS,
    ...(input.minRelevance === undefined ? {} : { minRelevance: input.minRelevance }),
  });
}

export function hitFact(hit: MemoryHit): Record<string, unknown> {
  const memory = hit.memory;
  const fact: Record<string, unknown> = {
    id: memory.id,
    kind: memory.kind,
    statement: memory.statement,
    agent_ref: memory.agentRef,
    session_type: memory.sessionType,
    created_at: memory.createdAt !== null ? memory.createdAt.toISOString() : null,
  };
  if (memory.tags.length > 0) {
    fact.tags = [...memory.tags];
  }
  if (hit.relevance !== null) {
    fact.relevance = Math.round(hit.relevance * 1000) / 1000;
  }
  return fact;
}
