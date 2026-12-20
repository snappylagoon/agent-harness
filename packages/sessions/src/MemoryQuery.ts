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

export { CANDIDATES_PER_CHANNEL, RRF_K, SCAN_BOUND, fuse, relevance, relevanceOf, rrf, lexicalCoverage, queryTerms };


export const DEFAULT_SEARCH_TIMEOUT_SECONDS = 2.0;
export const MAX_PATTERN = 256;

const nullableList = <T extends z.ZodType>(item: T) => z.array(item).readonly().nullable().default(null);

export const MemoryScopeSchema = z
  .strictObject({
    agentRefs: nullableList(z.string()),
    sessionTypes: nullableList(z.string()),
    ownerIds: nullableList(z.string()),
    sessionIds: nullableList(z.string()),
    teamRefs: nullableList(z.string()),
  })
  .readonly();
export type MemoryScope = z.infer<typeof MemoryScopeSchema>;

export const OPEN_SCOPE: MemoryScope = MemoryScopeSchema.parse({});

export function memoryScopeEmpty(scope: MemoryScope): boolean {
  return [scope.agentRefs, scope.sessionTypes, scope.ownerIds, scope.sessionIds, scope.teamRefs].some(
    (value) => value !== null && value.length === 0,
  );
}

const SCOPE_FIELDS = ["agentRefs", "sessionTypes", "ownerIds", "sessionIds", "teamRefs"] as const;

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

export const MemoryAccessSpecSchema = z
  .strictObject({
    scope: MemoryScopeSchema.default(() => OPEN_SCOPE),
    search: z.boolean().default(false),
    recall: z.boolean().default(false),
  })
  .readonly();
export type MemoryAccessSpec = z.infer<typeof MemoryAccessSpecSchema>;

export const MemoryMatchSchema = z
  .strictObject({
    text: z.string().min(1).nullable().default(null),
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
    pattern: z.string().min(1).max(MAX_PATTERN).nullable().default(null),
    mode: z.enum([SearchMode.Hybrid, SearchMode.Semantic, SearchMode.Keyword, SearchMode.Grep, SearchMode.Glob]).nullable().default(null),
    glob: z.string().min(1).nullable().default(null),
  })
  .readonly();
export type MemoryMatch = z.infer<typeof MemoryMatchSchema>;

export const MemoryQuerySchema = z
  .strictObject({
    scope: MemoryScopeSchema.default(() => OPEN_SCOPE),
    match: MemoryMatchSchema.default(() => MemoryMatchSchema.parse({})),
    kinds: nullableList(z.string()),
    since: z.date().nullable().default(null),
    includeSuperseded: z.boolean().default(false),
    limit: z.number().int().min(1).max(100).default(20),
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

export const MemoryAudienceSchema = z
  .strictObject({
    ownerId: z.string().nullable().default(null),
    privileged: z.boolean().default(false),
  })
  .readonly();
export type MemoryAudience = z.infer<typeof MemoryAudienceSchema>;

export type MemoryHit = {
  readonly memory: SessionMemory;
  readonly score: number | null;
  readonly relevance: number | null;
  readonly similarity: number | null;
  readonly sources: number;
  readonly memberIds: readonly string[];
};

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
  readonly semantic: boolean;
  readonly truncated?: boolean;
  readonly bound?: SearchBound | null;
  readonly notice?: string;
};

export const MemoryEmbeddingSchema = z
  .strictObject({
    model: z.string().min(1),
    dimensions: z.number().int().positive().optional(),
    batch: z.number().int().min(1).max(256).default(32),
    maxAttempts: z.number().int().min(1).max(EMBEDDING_MAX_ATTEMPTS).default(3),
  })
  .readonly();
export type MemoryEmbedding = z.infer<typeof MemoryEmbeddingSchema>;

export type MemorySearchHost = {
  readonly embedding?: MemoryEmbedding | null;
  readonly timeout?: number;
  readonly client?: unknown;
  readonly minRelevance?: number | null;
};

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

export type CurrentFirstKey = readonly [boolean, boolean, number, string];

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

export function jsPattern(pattern: string): RegExp {
  return new RegExp(pattern, "i");
}
