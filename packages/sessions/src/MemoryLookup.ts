import type { AiCaller } from "@agent-harness/core/Caller";
import type { AiClient } from "@agent-harness/core/Client";
import { AiCallerSchema } from "@agent-harness/core/Caller";
import { AiToolErrorKind, aiToolError } from "@agent-harness/agent/tools/Contract";
import type { AiToolError } from "@agent-harness/agent/tools/Contract";
import type { AiMemorySearchInput, MemoryAnswer, MemoryLookup } from "@agent-harness/agent/tools/Memory";
import { OWNER_ONLY } from "./Access";
import type { IAccessPolicy } from "./Access";
import { SessionError } from "./Errors";
import { checkedSearchMode } from "./search/Modes";
import { SearchMode } from "./search/Modes";
import { MemoryMatchSchema, MemoryScopeSchema, memorySearchHost } from "./MemoryQuery";
import type { MemoryAccessSpec, MemorySearchHost } from "./MemoryQuery";
import type { Session } from "./records/Session";
import type { ISessionUnitOfWork } from "./repositories/UnitOfWork";
import { hitFact, lookUpSessionMemory } from "./services/SessionMemory";
import type { LookUpSessionMemoryInput } from "./services/SessionMemory";
import { createSessionEnv } from "./services/Support";


export type Guard = (read: (uow: ISessionUnitOfWork) => Promise<unknown>) => Promise<unknown>;

const INPUT_REFUSALS: ReadonlySet<string> = new Set([
  "bad_pattern",
  "search_timeout",
  "invalid_input",
  "mode_unavailable",
  "pattern_too_long",
  "memory_not_found",
]);

type Read = (unit: ISessionUnitOfWork) => Promise<Awaited<ReturnType<typeof lookUpSessionMemory>>>;

type RunRead = (read: Read) => Promise<Awaited<ReturnType<typeof lookUpSessionMemory>>>;

function lookupFor(
  who: { readonly tenant: string; readonly id: string; ownerOf(caller: AiCaller | null): string | null },
  access: MemoryAccessSpec,
  host: MemorySearchHost | null,
  run: RunRead,
  policy: IAccessPolicy = OWNER_ONLY,
): MemoryLookup {
  return async (asked: AiMemorySearchInput, caller: AiCaller | null): Promise<MemoryAnswer | AiToolError> => {
    const given = memorySearchHost(host ?? {});
    const ownerId = who.ownerOf(caller);
    if (ownerId === null) {
      return aiToolError(AiToolErrorKind.Denied, "no_caller", "this search is for a person, and the call named none", false);
    }
    let mode: string | null;
    try {
      mode = searchModeOf(asked, given.embedding);
    } catch (error) {
      if (error instanceof SessionError) {
        return aiToolError(AiToolErrorKind.Input, error.code, error.message, false);
      }
      throw error;
    }
    const query: LookUpSessionMemoryInput = {
      tenant: who.tenant,
      ownerId,
      caller: caller ?? AiCallerSchema.parse({ id: ownerId }),
      access,
      scope: MemoryScopeSchema.parse({
        agentRefs: asked.agentRefs,
        sessionTypes: asked.sessionTypes,
        ownerIds: asked.ownerIds,
        sessionIds: asked.sessionIds,
      }),
      match: MemoryMatchSchema.parse({ text: asked.query, pattern: asked.pattern, glob: asked.glob, mode }),
      kinds: asked.kinds,
      since: asked.since,
      tags: asked.tags,
      tagsMode: asked.tagsMode,
      limit: asked.limit,
      embedding: given.embedding,
      timeout: given.timeout,
      minRelevance: asked.minRelevance ?? given.minRelevance ?? "auto",
    };

    const read: Read = async (unit) =>
      lookUpSessionMemory(createSessionEnv({ uow: unit, client: given.client as AiClient | null, access: policy }), query);

    let found: Awaited<ReturnType<typeof lookUpSessionMemory>>;
    try {
      found = await run(read);
    } catch (error) {
      if (error instanceof SessionError) {
        const kind = INPUT_REFUSALS.has(error.code) ? AiToolErrorKind.Input : AiToolErrorKind.Denied;
        return aiToolError(kind, error.code, error.message, false);
      }
      console.warn(`a memory search of ${who.id} failed`, error);
      return aiToolError(AiToolErrorKind.Target, "lookup_failed", "the memory search failed", false);
    }
    return {
      facts: found.hits.map((hit) => ({ ...hitFact(hit), sessions: hit.sources })),
      semantic: found.semantic,
      truncated: found.truncated ?? false,
      bound: found.bound ?? null,
      ...(found.notice === undefined ? {} : { notice: found.notice }),
    };
  };
}

export function searchModeOf(asked: { mode: string | null; query: string | null; pattern: string | null; glob: string | null }, embedding: object | null): SearchMode | null {
  if (asked.mode !== null) {
    return checkedSearchMode(asked.mode, embedding);
  }
  if (asked.query === null) {
    return asked.pattern !== null ? checkedSearchMode(SearchMode.Grep, embedding) : asked.glob !== null ? checkedSearchMode(SearchMode.Glob, embedding) : null;
  }
  return checkedSearchMode(null, embedding);
}

export function memoryLookup(
  uow: ISessionUnitOfWork,
  session: Session,
  access: MemoryAccessSpec,
  host: MemorySearchHost | null = null,
  options: { readonly guard?: Guard | null } = {},
): MemoryLookup {
  const guard = options.guard ?? null;
  return lookupFor(
    { tenant: session.tenant, id: `session ${session.id}`, ownerOf: () => session.ownerId },
    access,
    host,
    async (read) => (guard !== null ? ((await guard(read as never)) as Awaited<ReturnType<Read>>) : await read(uow)),
  );
}

export type LookupUnit = { readonly uow: ISessionUnitOfWork; release(): Promise<void> };

export function tenantMemoryLookup(
  open: () => Promise<LookupUnit>,
  tenant: string | (() => string),
  access: MemoryAccessSpec,
  host: MemorySearchHost | null = null,
  policy: IAccessPolicy = OWNER_ONLY,
): MemoryLookup {
  const tenantNow = (): string => (typeof tenant === "function" ? tenant() : tenant);
  return lookupFor(
    {
      get tenant() {
        return tenantNow();
      },
      get id() {
        return `tenant ${tenantNow()}`;
      },
      ownerOf: (caller) => (caller === null ? null : caller.id),
    },
    access,
    host,
    async (read) => {
      const unit = await open();
      try {
        return await read(unit.uow);
      } finally {
        await unit.release();
      }
    },
    policy,
  );
}
