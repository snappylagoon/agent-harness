/** `searchSessionMemory`, `lookUpSessionMemory`, and the embedding of a query. */
import type { AiCaller } from "@agent-harness/core/Caller";
import { AiEmbeddingPurpose } from "@agent-harness/core/generation/Settings";
import { isAiCallError } from "@agent-harness/core/generation/Result";
import type { AiCallError } from "@agent-harness/core/Errors";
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

/** The fewest facts one search reads, to collapse them into its `limit` hits and count their sources. */
export const MIN_FETCHED = 100;
/** The most facts one search reads to fill its `limit` with collapsed hits. */
export const MAX_FETCHED = 400;


// ── search ─────────────────────────────────────────────────────────────────────

export type SearchSessionMemoryInput = {
  /** The host's: its connection's, its session's; never a query's. */
  readonly tenant: string;
  readonly caller: AiCaller;
  readonly audience?: MemoryAudience;
  readonly query?: MemoryQuery;
  /** The host's model; none: full text only. */
  readonly embedding?: MemoryEmbedding | null;
  /** Seconds, on Postgres. */
  readonly timeout?: number;
  /**
   * The host's, never a client's: the session a turn recalls for, whose own facts are found whatever their visibility and
   * whatever the scope; a scope and visibility still bound every other session's.
   */
  readonly ownSessionId?: string | null;
  /** `grep` mode's rows and time (`search/Grep.ts`); the defaults are the scan bound and two seconds. */
  readonly scanBudget?: Partial<ScanBudget>;
  /**
   * The least relevance a hit of the words and meaning modes must have (`relevanceOf`: the larger of the share of the query's
   * distinctive words it holds and the cosine). A number; `"auto"`: `DEFAULT_MIN_RELEVANCE` (what the `memory` (op `search`) tool uses);
   * none: no floor (recall has its own gate).
   */
  readonly minRelevance?: number | "auto" | null;
};

/**
 * The floors `"auto"` means, from the live check (docs/specs/reports/LIVE_SEARCH_CHECK.md, 1): the right facts came back at 0.53 to 0.61 on
 * nomic-embed-text and 0.56 to 0.77 on qwen3-embedding, the unrelated ones at 0.32 to 0.40, and a word hit on one of six words at
 * 0.167. So the words alone floor at 0.4 (two of five of the query's distinctive words; one of three is not enough), and a query that was embedded at 0.42,
 * above every unrelated fact seen and below every right one. That meaning floor is the default for a model not measured; the models
 * that were have their own (`search/RelevanceFloors.ts`), since scores differ by model (the right fact: 0.19 on Titan v2, 0.53 on nomic).
 */
export const DEFAULT_MIN_RELEVANCE = { words: 0.4, meaning: DEFAULT_MEANING_FLOOR } as const;

/** Said when facts were left out under the floor. */
function floorNotice(count: number, floor: number): string {
  const [noun, verb, pronoun] = count === 1 ? ["fact", "was", "it"] : ["facts", "were", "them"];
  return `${count} ${noun} below the relevance floor ${floor} ${verb} left out: ask with a lower min_relevance to see ${pronoun}`;
}

/** The model client's embedding surface this module uses (an `AiClient`, or a fake in tests). */
export type EmbeddingClient = {
  capabilities(modelId: string): PromiseLike<unknown>;
  embed(address: string, inputs: string | readonly string[], settings?: Record<string, unknown>): PromiseLike<unknown>;
};

type EmbedCapabilities = {
  readonly input: { readonly purposes: boolean };
  readonly output: { readonly dimensions: ReadonlySet<number> };
};

/**
 * The settings an embedding call to the host's model takes: `purpose` only when the model takes one (Titan refuses it),
 * `dimensions` only when it offers that size. An `AiCallError` when the model does not resolve.
 */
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

/**
 * The query's text embedded for the semantic channel, or null: no text, no model, no client, or the model failed. A
 * failure is logged, never raised: the search goes on by full text.
 */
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
    const settings = await embeddingSettings(client, embedding, AiEmbeddingPurpose.Query);
    if (isAiCallError(settings)) {
      console.warn(`${label}: no embedding model ${embedding.model} (${settings.code}); full text only`);
      return null;
    }
    result = await client.embed(embedding.model, [text], settings);
  } catch (error) {
    // the model's failure, whatever it is, costs the semantic channel and never the search
    console.warn(`${label}: the query could not be embedded; full text only`, error);
    return null;
  }
  if (isAiCallError(result)) {
    console.warn(`${label}: the query could not be embedded (${result.code}); full text only`);
    return null;
  }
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

/**
 * The tenant's facts the query matches, within each type's `memory.visibility` for the audience; best first (newest first
 * with no text). Refuses `bad_pattern` and `search_timeout`; never fails on the embedding model.
 */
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
  // a mode is checked against what the host embeds, and what it needs is there, before anything is read
  const mode = query.match.mode === null ? null : checkedSearchMode(query.match.mode, embedding);
  const wanted = modeNeeds(mode, query.match);
  // the query is embedded before the first statement: no transaction is open across the model call
  const vector =
    mode === SearchMode.Keyword || mode === SearchMode.Grep || mode === SearchMode.Glob
      ? null
      : await queryVector(env, embedding, query.match.text);
  const visible = await visibleTypes(env, input.tenant);
  if (mode === SearchMode.Grep || mode === SearchMode.Glob) {
    return await scanSessionMemory(env, input, query, mode, visible, wanted, timeout);
  }
  const limit = query.limit;
  // read well past `limit`, so a statement's copies further down are counted in its `sources`, not only its first
  let fetch = Math.min(MAX_FETCHED, Math.max(MIN_FETCHED, 4 * limit));
  let hits: MemoryHit[];
  let scanCut = false;
  for (;;) {
    // `limit` counts hits after collapsing: fetch more until it is filled, or nothing more is found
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
  // a search by meaning or words that read the bound's worth of facts says so: the oldest were not looked at
  const cut = text !== null && scanCut ? { truncated: true, bound: { reason: "scan_bound", limit: SCAN_BOUND } as SearchBound } : {};
  if (text === null || floor === null) {
    return { hits: hits.slice(0, limit), semantic, ...cut };
  }
  if (!semantic && terms.length === 0) {
    // nothing a word search can use (only short or very common words): nothing is matched, and it says why
    return { hits: [], semantic, notice: NO_DISTINCTIVE_WORDS, ...cut };
  }
  const kept = hits.filter((hit) => (hit.relevance ?? 0) >= floor);
  const dropped = Math.min(hits.length, limit) - kept.slice(0, limit).length;
  return { hits: kept.slice(0, limit), semantic, ...(dropped > 0 ? { notice: floorNotice(dropped, floor) } : {}), ...cut };
}

/** What a mode needs of the query, as the pattern or glob compiled; `SessionRefused` (`invalid_input`, `bad_pattern`, `pattern_too_long`) when it is not there. */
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

/**
 * `grep` and `glob` over the facts: the newest `SCAN_BOUND` the scope, visibility and filters reach are read, then tested in
 * code against the statement (grep, bounded by the budget and the time) or the path `memory/facts/<id>` (glob). What was
 * not looked at is said (`truncated`, `bound`).
 */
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

/**
 * A turn's own search (the `memory` (op `search`) tool): the session's tenant and owner are the host's, from the session the turn
 * is of; `access` is the agent's (its spec's), and what the model asked is narrowed to it.
 */
export type LookUpSessionMemoryInput = {
  readonly tenant: string;
  /** The session's: whom the search is for. */
  readonly ownerId: string;
  readonly caller: AiCaller;
  readonly access: MemoryAccessSpec;
  /** What the model asked to narrow to. */
  readonly scope?: MemoryScope;
  readonly match?: MemoryMatch;
  readonly kinds?: readonly string[] | null;
  readonly since?: Date | null;
  /** Filters only (`MemoryQuery.tags`): never widens the scope. */
  readonly tags?: readonly string[];
  readonly tagsMode?: "any" | "all";
  readonly limit?: number;
  readonly embedding?: MemoryEmbedding | null;
  readonly timeout?: number;
  /** `searchSessionMemory`'s `minRelevance`. */
  readonly minRelevance?: number | "auto" | null;
};

/**
 * `searchSessionMemory` for an agent's turn: the model's scope narrowed to the agent's (`narrow`; nothing found when they
 * do not meet), on behalf of the session's owner and never privileged, as the session's tenant.
 */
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

/** A hit as a model reads it: the fact, where it is from, when, and how relevant; nothing of the session's people. */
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
