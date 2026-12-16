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

/**
 * The session side's answer to a turn's `memory` (op `search`) (specs/session-memory-search, A8): one function, for both paths.
 *
 *     const lookup = memoryLookup(uow, session, spec.memoryAccess, host, { guard: journal.reading });
 *     new MemoryTool(lookup);              // in process (`SpecAgentSource`): the tool calls it directly
 *     new RemoteAgent(..., { lookup });          // on a runtime: `RemoteAgent` calls it for each `turn.lookup`
 *
 * The rule is agent-kit's (`lookUpSessionMemory`): the session's tenant, its owner as the audience (never privileged), the
 * model's scope narrowed to the agent's. The host gives only the unit of work and the search's model and timeout
 * (`MemorySearchHost`). `guard` runs the read in turn with the journal's writes, because the loop's events and this share
 * one unit of work while the turn runs. A refusal (`bad_pattern`, `search_timeout`) is the call's error, in words the model
 * can act on; anything else is a `lookup_failed` error, logged, and the turn goes on.
 */

/** Runs `read` in turn with the journal's writes (the journal's `reading`). */
export type Guard = (read: (uow: ISessionUnitOfWork) => Promise<unknown>) => Promise<unknown>;

/** The model can ask again, narrower. */
const INPUT_REFUSALS: ReadonlySet<string> = new Set([
  "bad_pattern",
  "search_timeout",
  "invalid_input",
  "mode_unavailable",
  "pattern_too_long",
  "memory_not_found",
]);

type Read = (unit: ISessionUnitOfWork) => Promise<Awaited<ReturnType<typeof lookUpSessionMemory>>>;

/** How a read gets its unit of work, and gives it back. */
type RunRead = (read: Read) => Promise<Awaited<ReturnType<typeof lookUpSessionMemory>>>;

/** The one lookup both paths build: `who` says whose tenant and which person a search is for, `run` gives the read its unit. */
function lookupFor(
  who: { readonly tenant: string; readonly id: string; ownerOf(caller: AiCaller | null): string | null },
  access: MemoryAccessSpec,
  host: MemorySearchHost | null,
  run: RunRead,
  policy: IAccessPolicy = OWNER_ONLY,
): MemoryLookup {
  return async (asked: AiMemorySearchInput, caller: AiCaller | null): Promise<MemoryAnswer | AiToolError> => {
    // read at each search: a host whose embedding or client changes (a getter) is followed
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

/**
 * The mode a search runs: the one asked, checked against what the host embeds (`SessionRefused` `mode_unavailable`, naming the
 * allowed ones); none asked: `grep` or `glob` when only a pattern or a glob is given, the host's default with a query, and none
 * (the filters alone, newest first) when nothing to match is given.
 */
export function searchModeOf(asked: { mode: string | null; query: string | null; pattern: string | null; glob: string | null }, embedding: object | null): SearchMode | null {
  if (asked.mode !== null) {
    return checkedSearchMode(asked.mode, embedding);
  }
  if (asked.query === null) {
    return asked.pattern !== null ? checkedSearchMode(SearchMode.Grep, embedding) : asked.glob !== null ? checkedSearchMode(SearchMode.Glob, embedding) : null;
  }
  return checkedSearchMode(null, embedding);
}

/**
 * The lookup a turn of `session` answers its `memory` (op `search`) with: `{ facts: [...], semantic: boolean }`, or the call's
 * error. `guard` (the journal's `reading`) runs it in turn with the turn's own writes.
 */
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

/** A unit of work a lookup reads in, and how it is given back. */
export type LookupUnit = { readonly uow: ISessionUnitOfWork; release(): Promise<void> };

/**
 * The lookup of a deployment with no session to read it from (the registry's `memory` (op `search`), configured in a plugins file):
 * `tenant` and `access` are the deployment's, and the person a search is for is the caller of the tool call, never anything
 * the model said. `open` gives the unit of work a search reads in, and `release` ends it (a store that gives a unit a
 * connection of its own needs it back; one that shares a unit leaves it be).
 */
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
