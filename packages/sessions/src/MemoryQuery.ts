import { z } from "zod";

import { MAX_TAGS, checkedTags } from "@agent-harness/core/MemoryTags";
import { normalStatement } from "@agent-harness/core";
import { EMBEDDING_MAX_ATTEMPTS } from "./records/Embedding";
import { MemoryOrigin } from "./records/Memory";
import type { SessionMemory } from "./records/Memory";
import type { SearchBound } from "./search/Grep";
import { SearchMode } from "./search/Modes";
import { CANDIDATES_PER_CHANNEL, RRF_K, SCAN_BOUND, fuse, relevance, relevanceOf, rrf } from "./search/Rank";
import { lexicalCoverage, queryTerms } from "./search/Terms";

// The search core (`./search/`) is what memory search and session history search share: tokenising, the word channel, the
// cosine, fusion, absolute relevance and the scan bound. Re-exported here, where memory search always found them.
export { CANDIDATES_PER_CHANNEL, RRF_K, SCAN_BOUND, fuse, relevance, relevanceOf, rrf, lexicalCoverage, queryTerms };

/**
 * A search of a tenant's facts across sessions, as values: what is asked (`MemoryQuery`), on whose behalf
 * (`MemoryAudience`), what comes back (`MemorySearchResult`), and the host's embedding model (`MemoryEmbedding`).
 *
 * The tenant is never a field of a query: the host gives it (`searchSessionMemory`), so a query cannot cross one. A
 * scope only narrows: `null` is "any", an array is "one of these", an empty array is "none of them" (and finds nothing).
 *
 * `text` ranks; `keywords` and `pattern` filter. With text, two channels rank what the filters leave, the semantic one
 * (cosine against the query's vector, only facts embedded by the same model) and the lexical one (the query's terms a
 * statement holds), fused by Reciprocal Rank Fusion (`fuse`); without text, the newest come first. The order is the fusion's;
 * the **relevance** a hit carries, which recall's gate reads (`recall.minRelevance`), is not rank at all but the larger of
 * two absolute measures (`relevanceOf`): the share of the query's distinctive terms the statement holds, and the cosine.
 * So a fact that bears on nothing asked is below any floor, however few facts there are to rank. The rule is here; the
 * repository (`storage/orm/mikro/repositories/Memories.ts`) applies it, the same on every database.
 *
 * An agent reaches the facts through `MemoryAccessSpec` (the client's, on its `AgentSpec`): the most it may see beyond its
 * own session. The model asks within it, and `narrow` keeps what it asks to that: a scope the model gives only narrows.
 */

/** The longest one search may run on Postgres, unless the host says. */
export const DEFAULT_SEARCH_TIMEOUT_SECONDS = 2.0;
/** The longest regex a query may give: with the statement timeout, what bounds a scan. */
export const MAX_PATTERN = 256;

const nullableList = <T extends z.ZodType>(item: T) => z.array(item).readonly().nullable().default(null);

/** Which facts a search may look at, beyond the tenant: each field narrows, `null` leaves it open. */
export const MemoryScopeSchema = z
  .strictObject({
    /** null: every agent. */
    agentRefs: nullableList(z.string()),
    /** null: every type. */
    sessionTypes: nullableList(z.string()),
    /** null: every person. */
    ownerIds: nullableList(z.string()),
    /** null: every session. */
    sessionIds: nullableList(z.string()),
    /**
     * The teams whose sessions' facts (`SessionMemory.teamRef`); null: every team, and the facts with none. A fact with no
     * team is matched by no array: only an unscoped search (an administrator's) finds it.
     */
    teamRefs: nullableList(z.string()),
  })
  .readonly();
export type MemoryScope = z.infer<typeof MemoryScopeSchema>;

/** The scope that leaves everything open. */
export const OPEN_SCOPE: MemoryScope = MemoryScopeSchema.parse({});

/** Some field names nothing at all: no fact can be in it. */
export function memoryScopeEmpty(scope: MemoryScope): boolean {
  return [scope.agentRefs, scope.sessionTypes, scope.ownerIds, scope.sessionIds, scope.teamRefs].some(
    (value) => value !== null && value.length === 0,
  );
}

const SCOPE_FIELDS = ["agentRefs", "sessionTypes", "ownerIds", "sessionIds", "teamRefs"] as const;

/**
 * What `requested` asks of `allowed`, and never more: field by field the intersection (`null` is "any", so either side's
 * `null` leaves the other's). `null` when some field intersects to nothing: there is nothing to find, and the search is not
 * run. Pure, so the rule that a model narrows and never widens is tested alone.
 */
export function narrow(allowed: MemoryScope, requested: MemoryScope): MemoryScope | null {
  const fields: Record<string, readonly string[] | null> = {};
  for (const name of SCOPE_FIELDS) {
    const mine = allowed[name];
    const asked = requested[name];
    let value: readonly string[] | null;
    if (mine === null) {
      value = asked;
    } else if (asked === null) {
      value = mine;
    } else {
      value = [...new Set(asked.filter((item) => mine.includes(item)))];
    }
    if (value !== null && value.length === 0) {
      return null;
    }
    fields[name] = value;
  }
  return MemoryScopeSchema.parse(fields);
}

/**
 * What an agent may reach of its tenant's facts (`AgentSpec.memoryAccess`), given by the client, so trusted: `scope` is the
 * most it may see beyond its own session; `search` offers it the `memory` (op `search`) tool; `recall` lets a turn recall from
 * `scope` when its type's `memory.recall.sources` is `tenant`.
 */
export const MemoryAccessSpecSchema = z
  .strictObject({
    scope: MemoryScopeSchema.default(() => OPEN_SCOPE),
    search: z.boolean().default(false),
    recall: z.boolean().default(false),
  })
  .readonly();
export type MemoryAccessSpec = z.infer<typeof MemoryAccessSpecSchema>;

/** What a fact must say. `text` ranks; `keywords` and `pattern` filter, and all three combine. */
export const MemoryMatchSchema = z
  .strictObject({
    /** Ranks: semantic + full-text, fused (RRF). */
    text: z.string().min(1).nullable().default(null),
    /** Filters: literal, case-insensitive substrings. */
    keywords: z
      .array(z.string())
      .max(20)
      .readonly()
      .default(() => [])
      .superRefine((keywords, ctx) => {
        if (keywords.some((keyword) => keyword.trim() === "")) {
          ctx.addIssue({ code: "custom", message: "a keyword is not blank" });
        }
      }),
    keywordsMode: z.enum(["any", "all"]).default("any"),
    /** Filters: POSIX regex, `~*`. In `grep` mode it is the search itself, bounded (`search/Grep.ts`). */
    pattern: z.string().min(1).max(MAX_PATTERN).nullable().default(null),
    /**
     * How the search runs (`search/Modes.ts`). null: as before (`text` ranks by both channels when the host embeds, the
     * word channel alone when it does not; `keywords` and `pattern` filter). A mode is checked against the host's
     * embedding: `hybrid` and `semantic` need one, and refuse (`mode_unavailable`) without. `keyword`, `hybrid` and
     * `semantic` need `text`; `grep` needs `pattern`; `glob` needs `glob`.
     */
    mode: z.enum([SearchMode.Hybrid, SearchMode.Semantic, SearchMode.Keyword, SearchMode.Grep, SearchMode.Glob]).nullable().default(null),
    /** `glob` mode: a glob over `memory/facts/<id>` (`search/Glob.ts`). */
    glob: z.string().min(1).nullable().default(null),
  })
  .readonly();
export type MemoryMatch = z.infer<typeof MemoryMatchSchema>;

export const MemoryQuerySchema = z
  .strictObject({
    scope: MemoryScopeSchema.default(() => OPEN_SCOPE),
    match: MemoryMatchSchema.default(() => MemoryMatchSchema.parse({})),
    /** null: every kind. */
    kinds: nullableList(z.string()),
    /** Written at or after. */
    since: z.date().nullable().default(null),
    includeSuperseded: z.boolean().default(false),
    limit: z.number().int().min(1).max(100).default(20),
    /**
     * Filters on a fact's tags (tags.md), normalised: a fact holding any of them (`any`), or all of them (`all`); none
     * filters nothing. A filter only narrows what the scope reaches.
     */
    tags: z
      .array(z.string())
      .max(MAX_TAGS)
      .readonly()
      .default(() => [])
      .transform((tags, ctx): readonly string[] => {
        try {
          return checkedTags(tags);
        } catch (error) {
          ctx.addIssue({ code: "custom", message: error instanceof Error ? error.message : String(error) });
          return z.NEVER;
        }
      }),
    tagsMode: z.enum(["any", "all"]).default("any"),
  })
  .readonly();
export type MemoryQuery = z.infer<typeof MemoryQuerySchema>;

/**
 * On whose behalf a search runs: it decides the facts of `owner`-visibility types. A `session`-visibility fact is never
 * found, whoever asks; a `tenant` one always is.
 */
export const MemoryAudienceSchema = z
  .strictObject({
    /** The person the search is for; null: no one in particular. */
    ownerId: z.string().nullable().default(null),
    /** Sees `owner` facts of anyone (an administrator), never `session` ones. */
    privileged: z.boolean().default(false),
  })
  .readonly();
export type MemoryAudience = z.infer<typeof MemoryAudienceSchema>;

/**
 * A search collapses the active facts that are one fact (a cluster, or one `normalStatement`) into one hit, its current
 * fact (`currentFirst`). `memory` is with its scope, origin and authorship; without its vector (`SessionMemory.bare`).
 */
export type MemoryHit = {
  readonly memory: SessionMemory;
  /** RRF, the ranking; null when ordered by recency. */
  readonly score: number | null;
  /** `score` against the best a hit could score in the channels that ran, 0..1, for display. */
  readonly relevance: number | null;
  /** Raw cosine against the query's vector, or null. */
  readonly similarity: number | null;
  /** How many sessions hold the fact, among the facts the search found. */
  readonly sources: number;
  /** Every fact it stands for, current first (its own first); empty when not collapsed. */
  readonly memberIds: readonly string[];
};

/** A hit as a repository returns it: one fact, not collapsed yet. */
export function memoryHit(
  memory: SessionMemory,
  found: { score?: number | null; relevance?: number | null; similarity?: number | null } = {},
): MemoryHit {
  return {
    memory,
    score: found.score ?? null,
    relevance: found.relevance ?? null,
    similarity: found.similarity ?? null,
    sources: 1,
    memberIds: [],
  };
}

export type MemorySearchResult = {
  readonly hits: readonly MemoryHit[];
  /** False: the query was not embedded (no text, no model, or the model failed), so no cosine ranked it. */
  readonly semantic: boolean;
  /** True: the search did not look at everything it reaches (`bound` says why); only `grep` and `glob` over a long list set it. */
  readonly truncated?: boolean;
  readonly bound?: SearchBound | null;
  /** Something the model should know about what it asked; left out when there is nothing. */
  readonly notice?: string;
};

/**
 * The host's embedding model for memory: what a query's text (and, later, each fact) is embedded with. With none, nothing
 * is embedded and a search is full-text only.
 */
export const MemoryEmbeddingSchema = z
  .strictObject({
    /** An address `AiClient.embed` resolves (`bedrock-eu:amazon.titan-embed-text-v2:0`). */
    model: z.string().min(1),
    /**
     * The size asked of the model when it offers that size; omitted, the model's own. A vector records its own model and
     * size, and a query compares only vectors of the same model and size.
     */
    dimensions: z.number().int().positive().optional(),
    /** Facts per embedder pass. */
    batch: z.number().int().min(1).max(256).default(32),
    /** Tries per fact before it is given up on. */
    maxAttempts: z.number().int().min(1).max(EMBEDDING_MAX_ATTEMPTS).default(3),
  })
  .readonly();
export type MemoryEmbedding = z.infer<typeof MemoryEmbeddingSchema>;

/**
 * What a host gives the searches it runs for an agent (the `memory` (op `search`) tool, recall): the embedding model and the
 * client that embeds a query's text (either none: full text only), and the longest one search may run.
 */
export type MemorySearchHost = {
  readonly embedding?: MemoryEmbedding | null;
  /** Seconds. */
  readonly timeout?: number;
  readonly client?: unknown;
  /** The `memory` (op `search`) tool's floor when the call names none (default: `DEFAULT_MIN_RELEVANCE`, by whether the query was embedded). */
  readonly minRelevance?: number | null;
};

/** A host with its defaults read. */
export type ResolvedMemorySearchHost = {
  readonly embedding: MemoryEmbedding | null;
  readonly timeout: number;
  readonly client: unknown;
  readonly minRelevance: number | null;
};

export function memorySearchHost(host: MemorySearchHost = {}): ResolvedMemorySearchHost {
  return {
    embedding: host.embedding ?? null,
    timeout: host.timeout ?? DEFAULT_SEARCH_TIMEOUT_SECONDS,
    client: host.client ?? null,
    minRelevance: host.minRelevance ?? null,
  };
}

/** The sort key of `currentFirst`: false sorts before true, then smaller numbers, then the id. */
export type CurrentFirstKey = readonly [boolean, boolean, number, string];

/**
 * The order a cluster's facts stand in, its current fact first: a person's (`manual`, `edited`) before an extracted one,
 * which never supersedes it (deduplication.md, Decided), then the newest.
 */
export function currentFirst(fact: MemoryHit | SessionMemory): CurrentFirstKey {
  const memory = "memory" in fact ? fact.memory : fact;
  const at = memory.createdAt ?? null;
  const byPerson = memory.origin === MemoryOrigin.Manual || memory.origin === MemoryOrigin.Edited;
  return [!byPerson, at === null, at !== null ? -at.getTime() / 1000 : 0, String(memory.id)];
}

function compareKeys(a: CurrentFirstKey, b: CurrentFirstKey): number {
  for (let index = 0; index < 4; index += 1) {
    const left = a[index] as boolean | number | string;
    const right = b[index] as boolean | number | string;
    if (left < right) {
      return -1;
    }
    if (left > right) {
      return 1;
    }
  }
  return 0;
}

/**
 * `hits` with the active facts that are one fact as one hit, in the order of its best-ranked fact. Facts are one fact when
 * they share a cluster (the embedder's resolution, `clusterId`) or say the same (`normalStatement`): a fact not resolved
 * yet is grouped by its statement, and equal statements of two clusters (two agents' facts, in a search across a team) are
 * one hit at read time only, still two clusters. The hit is the group's current fact (`currentFirst`), with the best
 * score, relevance and similarity among them, how many sessions hold one (`sources`) and every fact it stands for
 * (`memberIds`). A superseded fact (`includeSuperseded`) is never collapsed: it is an edit's history.
 *
 * Only what was found is collapsed, and a search finds only what its audience may see, so no fact of another person or of
 * a session the audience may not see is ever counted in, or hidden behind, a hit.
 */
export function collapse(hits: readonly MemoryHit[]): MemoryHit[] {
  const parent = new Map<number, number>();
  const root = (start: number): number => {
    let index = start;
    while (parent.get(index) !== index) {
      const up = parent.get(index) as number;
      parent.set(index, parent.get(up) as number);
      index = parent.get(index) as number;
    }
    return index;
  };

  // a cluster's, or a statement's, first hit
  const firstOf = new Map<string, number>();
  hits.forEach((hit, index) => {
    parent.set(index, index);
    if (hit.memory.supersededBy !== null && hit.memory.supersededBy !== undefined) {
      return;
    }
    const keys = [`statement\u0000${normalStatement(hit.memory.statement)}`];
    if (hit.memory.clusterId !== null && hit.memory.clusterId !== undefined) {
      keys.push(`cluster\u0000${hit.memory.clusterId}`);
    }
    for (const key of keys) {
      const first = firstOf.get(key);
      if (first !== undefined) {
        parent.set(root(index), root(first));
      } else {
        firstOf.set(key, index);
      }
    }
  });

  // by root, in the order of each group's first (best-ranked) hit
  const groups = new Map<number, MemoryHit[]>();
  hits.forEach((hit, index) => {
    const key = root(index);
    const group = groups.get(key);
    if (group === undefined) {
      groups.set(key, [hit]);
    } else {
      group.push(hit);
    }
  });

  const collapsed: MemoryHit[] = [];
  for (const found of groups.values()) {
    // the first found: the best ranked
    const best = found[0] as MemoryHit;
    if (best.memory.supersededBy !== null && best.memory.supersededBy !== undefined) {
      collapsed.push({ ...best, memberIds: [best.memory.id] });
      continue;
    }
    const members = [...found].sort((a, b) => compareKeys(currentFirst(a), currentFirst(b)));
    const similarities = members.flatMap((member) => (member.similarity === null ? [] : [member.similarity]));
    collapsed.push({
      memory: (members[0] as MemoryHit).memory,
      score: best.score,
      relevance: best.relevance,
      similarity: similarities.length > 0 ? Math.max(...similarities) : null,
      sources: new Set(members.map((member) => member.memory.sessionId)).size,
      memberIds: members.map((member) => member.memory.id),
    });
  }
  return collapsed;
}

/** The pattern as JavaScript compiles it, case-insensitive: the in-memory path's `REGEXP`. Throws `SyntaxError`. */
export function jsPattern(pattern: string): RegExp {
  return new RegExp(pattern, "i");
}
