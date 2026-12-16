/**
 * `readSessionMemory`: one fact by id, with the cluster it belongs to and its edit history; what the `memory` tool (op `read`) answers.
 *
 * The rules are the search's (`searchSessionMemory`): the tenant is the host's, the caller is asked `SessionAction.SearchMemory`,
 * and a fact is read only where a search would find it: its session type shares facts (`memory.visibility` `tenant`, or `owner`
 * and the audience is the fact's owner), and it is inside the host's `scope`. A fact that is missing, hidden, or another
 * tenant's is `memory_not_found`; every other fact named (a cluster's member, an earlier version) is shown only if it too passes.
 * So a guessed id reads nothing a search could not have shown. A superseded fact is read (that is its history).
 *
 * The id may be given as the path a glob matches, `memory/facts/<id>`.
 */

import type { AiCaller } from "@agent-harness/core/Caller";
import { allowed, SessionAction } from "../Access";
import { SessionForbidden, SessionNotFound } from "../Errors";
import type { MemoryScope } from "../MemoryQuery";
import { OPEN_SCOPE } from "../MemoryQuery";
import type { MemoryVisibility, SessionMemory } from "../records";
import { sessionMemoryBare } from "../records";
import { historyOf, visibleTypes } from "./SessionMemoryForget";
import type { SessionEnv } from "./Support";

export type ReadSessionMemoryInput = {
  /** The host's: its connection's; never a query's. */
  readonly tenant: string;
  readonly caller: AiCaller;
  /** The person the read is for (the audience of an `owner`-visibility type); the caller's id on a tenant's tool. */
  readonly ownerId: string;
  /** The most of the tenant's facts the host lets this read reach; default: all. */
  readonly scope?: MemoryScope;
  /** A fact id, or `memory/facts/<id>`. */
  readonly memoryId: string;
};

export type ReadSessionMemoryOutput = {
  readonly fact: SessionMemory;
  /** The facts that stand for the same thing (one sharing boundary's cluster) that this read may see, the fact among them; null: it has no cluster. */
  readonly cluster: { readonly id: string; readonly members: readonly SessionMemory[]; readonly sessions: number } | null;
  /** The line of versions the fact is in, oldest first (its edits and what superseded it), those this read may see. */
  readonly history: readonly SessionMemory[];
};

const FACT_PATH = "memory/facts/";

/** Whether the scope reaches the fact: every field that names values must name the fact's. */
function scopeReaches(scope: MemoryScope, fact: SessionMemory): boolean {
  const checks: readonly [readonly string[] | null, string | null][] = [
    [scope.agentRefs, fact.agentRef],
    [scope.sessionTypes, fact.sessionType],
    [scope.ownerIds, fact.ownerId],
    [scope.sessionIds, fact.sessionId],
    [scope.teamRefs, fact.teamRef],
  ];
  return checks.every(([values, own]) => values === null || (own !== null && values.includes(own)));
}

export async function readSessionMemory(env: SessionEnv, input: ReadSessionMemoryInput): Promise<ReadSessionMemoryOutput> {
  if (input.tenant === "") {
    throw new SessionNotFound("memory_not_found", "no such fact");
  }
  if (!allowed(env.access, input.caller, null, SessionAction.SearchMemory)) {
    throw new SessionForbidden("memory_search_forbidden", "you may not read memory across sessions");
  }
  const bound = env.access.visibility(input.caller).tenant;
  if (bound !== null && bound !== input.tenant) {
    throw new SessionNotFound("memory_not_found", "no such fact");
  }
  const scope = input.scope ?? OPEN_SCOPE;
  const visible: ReadonlyMap<string, MemoryVisibility> = await visibleTypes(env, input.tenant);
  const reads = (fact: SessionMemory): boolean => {
    if (fact.tenant !== input.tenant || !scopeReaches(scope, fact)) {
      return false;
    }
    const how = visible.get(fact.sessionType);
    return how === "tenant" || (how === "owner" && fact.ownerId === input.ownerId);
  };

  const id = input.memoryId.startsWith(FACT_PATH) ? input.memoryId.slice(FACT_PATH.length) : input.memoryId;
  const fact = id === "" ? null : await env.uow.memories.get(id);
  if (fact === null || !reads(fact)) {
    throw new SessionNotFound("memory_not_found", `no fact ${input.memoryId}`);
  }

  let cluster: ReadSessionMemoryOutput["cluster"] = null;
  if (fact.clusterId !== null) {
    const members = (await env.uow.memories.clusterMembers([fact.clusterId])).filter((member) => reads(member));
    const shown = members.some((member) => member.id === fact.id) ? members : [fact, ...members];
    shown.sort((a, b) => (a.createdAt?.getTime() ?? 0) - (b.createdAt?.getTime() ?? 0) || (a.id < b.id ? -1 : 1));
    const live = shown.filter((member) => member.supersededBy === null);
    cluster = {
      id: fact.clusterId,
      members: shown.map(sessionMemoryBare),
      sessions: new Set(live.map((member) => member.sessionId)).size,
    };
  }

  const earlier = historyOf(fact, await env.uow.memories.ofSession(fact.sessionId));
  const later: SessionMemory[] = [];
  const seen = new Set([fact.id, ...earlier.map((one) => one.id)]);
  let current = fact;
  while (current.supersededBy !== null && later.length < 100) {
    const newer = await env.uow.memories.get(current.supersededBy);
    if (newer === null || seen.has(newer.id) || newer.tenant !== fact.tenant) {
      break;
    }
    seen.add(newer.id);
    later.push(newer);
    current = newer;
  }
  const history = [...[...earlier].reverse(), fact, ...later].filter((one) => one.id === fact.id || reads(one));
  return { fact: sessionMemoryBare(fact), cluster, history: history.map(sessionMemoryBare) };
}

/** A fact as a model reads it in a read: what a search shows, and how it came to be. */
function factWire(fact: SessionMemory, current: boolean): Record<string, unknown> {
  return {
    id: fact.id,
    kind: fact.kind,
    statement: fact.statement,
    agent_ref: fact.agentRef,
    session_type: fact.sessionType,
    origin: fact.origin,
    created_at: fact.createdAt === null ? null : fact.createdAt.toISOString(),
    ...(fact.tags.length > 0 ? { tags: [...fact.tags] } : {}),
    current,
  };
}

/** A read as a model reads it: wire names, snake_case. */
export function memoryReadWire(read: ReadSessionMemoryOutput): Record<string, unknown> {
  const current = (fact: SessionMemory): boolean => fact.supersededBy === null;
  return {
    fact: { ...factWire(read.fact, current(read.fact)), ...(read.fact.supersededBy === null ? {} : { superseded_by: read.fact.supersededBy }) },
    cluster:
      read.cluster === null
        ? null
        : {
            id: read.cluster.id,
            sessions: read.cluster.sessions,
            facts: read.cluster.members.map((member) => factWire(member, current(member))),
          },
    history: read.history.map((version) => factWire(version, current(version))),
  };
}
