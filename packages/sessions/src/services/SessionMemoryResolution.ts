
import { OperationEventKind } from "@agent-harness/core/Authoring";
import {
  newId,
  type IAiGenerator,
  AiCallerKind,
  AiCallerSchema,
  type AiCaller,
  ENDPOINT_KINDS,
  OPERATIONS,
  mergedTags,
} from "@agent-harness/core";

import { INHERIT_MODEL, operationSettings, type OperationsSettings, resolveMemory as runResolveMemory, type OperationOutcome } from "@agent-harness/agent";
import type { ResolveInput } from "@agent-harness/agent/Authoring";
import { OperationRunStatus, OperationSkipReason, OperationTrigger } from "@agent-harness/core/Authoring";
import type { AiResolution } from "@agent-harness/core/Authoring";
import { aiResolutionVerdict } from "@agent-harness/core/Authoring";
import { memoryBoundary, memoryBoundaryHolds, memoryBoundaryLockKey } from "../MemoryBoundary";
import type { MemoryBoundary } from "../MemoryBoundary";
import { currentFirst } from "../MemoryQuery";
import { tombstoned } from "../MemoryTombstones";
import { MemoryOrigin } from "../records";
import type { MemoryVisibility, SessionMemory, SessionVector } from "../records";
import type { SessionConfig } from "../records/Settings";
import { memoryResolve as resolvePolicyOf, RESOLVE_DEFAULTS } from "../SettingsLadder";
import type { ResolvePolicy } from "../SettingsLadder";
import { NO_SESSION, operationHistoryOf, recordOperationRun, tenantScope } from "../OperationRuns";
import { turnOwnerOf } from "../TurnOwner";
import { recordRemoval, reinstate, visibleTypes } from "./SessionMemoryForget";
import type { SessionEnv } from "./Support";

const SYSTEM_CALLER: AiCaller = AiCallerSchema.parse({ id: `system:${OPERATIONS["memory.resolve"].id}`, kind: AiCallerKind.Service });
export { NO_SESSION };
export const NEIGHBOURS_PER_CANDIDATE = 4;
export const NEIGHBOUR_SCAN_BOUND = 2000;

export type ResolveAction =
  | "own"
  | "joined"
  | "judged_same"
  | "updated"
  | "member"
  | "new"
  | "unresolved"
  | "tombstoned"
  | "deferred";

export type MemoryResolution = {
  readonly action: ResolveAction;
  readonly clusterId?: string | null;
  readonly superseded?: readonly string[];
  readonly judged?: boolean;
  readonly scanCut?: boolean;
};

export type ResolveJudge = {
  readonly operations: OperationsSettings | undefined;
  readonly main: string;
  readonly cap: number | null;
};

export function judgeOfConfig(_env: SessionEnv, config: SessionConfig): ResolveJudge | null {
  const operations: OperationsSettings | undefined = config.operations;
  const resolve = operationSettings(operations, OPERATIONS["memory.resolve"].id);
  const executor = resolve.executors.find((one) => one.endpoint === ENDPOINT_KINDS.Chat);
  if (!resolve.enabled || executor === undefined || !("model" in executor)) {
    return null;
  }
  const address = executor.model === INHERIT_MODEL || executor.model === undefined ? (operations?.model ?? "") : executor.model;
  if (address === "") {
    return null;
  }
  return { operations, main: address, cap: resolve.budget?.max_tokens ?? null };
}

export class ResolveContext {
  private readonly visibilities = new Map<string, Map<string, MemoryVisibility>>();

  private readonly policies = new Map<string, ResolvePolicy>();

  private readonly judges = new Map<string, ResolveJudge | null>();

  judgeTokens = 0;

  async judgeOf(env: SessionEnv, tenant: string, sessionType: string): Promise<ResolveJudge | null> {
    const key = `${tenant}${sessionType}`;
    if (!this.judges.has(key)) {
      const layer = await env.uow.sessionTypes.latestSettings(sessionType);
      this.judges.set(key, layer !== null && env.client !== null ? judgeOfConfig(env, layer.config) : null);
    }
    return this.judges.get(key) ?? null;
  }

  async visibilityOf(env: SessionEnv, tenant: string): Promise<Map<string, MemoryVisibility>> {
    let seen = this.visibilities.get(tenant);
    if (seen === undefined) {
      seen = await visibleTypes(env, tenant);
      this.visibilities.set(tenant, seen);
    }
    return seen;
  }

  async policyOf(env: SessionEnv, tenant: string, sessionType: string): Promise<ResolvePolicy> {
    const key = `${tenant}\u001f${sessionType}`;
    let policy = this.policies.get(key);
    if (policy === undefined) {
      const layer = await env.uow.sessionTypes.latestSettings(sessionType);
      policy = layer !== null ? resolvePolicyOf(layer.config) : RESOLVE_DEFAULTS;
      this.policies.set(key, policy);
    }
    return policy;
  }

  async sharingBoundary(env: SessionEnv, fact: SessionMemory): Promise<MemoryBoundary | null> {
    if (fact.sessionType === null || fact.sessionType === undefined) {
      return null;
    }
    return memoryBoundary(fact, await this.visibilityOf(env, fact.tenant));
  }

  async boundaryOf(env: SessionEnv, fact: SessionMemory): Promise<[MemoryBoundary | null, ResolvePolicy]> {
    if (fact.sessionType === null || fact.sessionType === undefined) {
      return [null, RESOLVE_DEFAULTS];
    }
    const policy = await this.policyOf(env, fact.tenant, fact.sessionType);
    if (!policy.enabled) {
      return [null, policy];
    }
    return [await this.sharingBoundary(env, fact), policy];
  }
}

type Cluster = {
  readonly clusterId: string;
  readonly similarity: number;
  readonly current: SessionMemory;
  readonly members: SessionMemory[];
};

function byCurrentFirst(left: SessionMemory, right: SessionMemory): number {
  const a = currentFirst(left);
  const b = currentFirst(right);
  for (let index = 0; index < a.length; index += 1) {
    const x = a[index] as boolean | number | string;
    const y = b[index] as boolean | number | string;
    if (x < y) {
      return -1;
    }
    if (x > y) {
      return 1;
    }
  }
  return 0;
}

async function clustersOf(
  env: SessionEnv,
  near: readonly (readonly [SessionMemory, number])[],
  boundary: MemoryBoundary,
): Promise<Cluster[]> {
  const best = new Map<string, number>();
  for (const [fact, similarity] of near) {
    if (fact.clusterId !== null) {
      best.set(fact.clusterId, Math.max(best.get(fact.clusterId) ?? -1, similarity));
    }
  }
  const members = new Map<string, SessionMemory[]>();
  for (const member of await env.uow.memories.clusterMembers([...best.keys()])) {
    if (member.clusterId !== null && memoryBoundaryHolds(boundary, member)) {
      const list = members.get(member.clusterId) ?? [];
      list.push(member);
      members.set(member.clusterId, list);
    }
  }
  const clusters: Cluster[] = [];
  for (const [clusterId, similarity] of best) {
    const list = members.get(clusterId);
    const current = list === undefined ? undefined : [...list].sort(byCurrentFirst)[0];
    if (list !== undefined && current !== undefined) {
      clusters.push({ clusterId, similarity, current, members: list });
    }
  }
  return clusters.sort((left, right) => right.similarity - left.similarity);
}

async function supersede(env: SessionEnv, fact: SessionMemory, cluster: Cluster): Promise<string[]> {
  const superseded: string[] = [];
  for (const member of cluster.members) {
    if (member.id === fact.id || member.origin !== MemoryOrigin.Extracted) {
      continue;
    }
    if ((await env.uow.memories.setSupersededBy(member.id, fact.id, null)) === 0) {
      continue;
    }
    superseded.push(member.id);
    fact.tags = mergedTags(fact.tags, member.tags);
  }
  await env.uow.memories.setCluster(fact.id, fact.clusterId);
  await env.uow.memories.setTags(fact.id, fact.tags);
  return superseded;
}

async function join(
  env: SessionEnv,
  fact: SessionMemory,
  clusterId: string,
  boundary: MemoryBoundary | null = null,
): Promise<void> {
  fact.clusterId = clusterId;
  await env.uow.memories.setCluster(fact.id, clusterId);
  if (boundary !== null) {
    await carryTags(env, fact, clusterId, boundary);
  }
}

async function carryTags(env: SessionEnv, fact: SessionMemory, clusterId: string, boundary: MemoryBoundary): Promise<void> {
  const members = (await env.uow.memories.clusterMembers([clusterId])).filter(
    (member) => memoryBoundaryHolds(boundary, member) && member.id !== fact.id,
  );
  members.push(fact);
  const current = [...members].sort(byCurrentFirst)[0];
  if (current === undefined) {
    return;
  }
  const [row] = await env.uow.memories.lockEach([current.id]);
  if (row === undefined) {
    return;
  }
  const union = mergedTags(row.tags, ...members.map((member) => member.tags));
  if (union.length !== row.tags.length || union.some((tag, index) => tag !== row.tags[index])) {
    await env.uow.memories.setTags(current.id, union);
  }
}

type Verdicts = {
  readonly answered: ReadonlySet<string>;
  readonly verdictOf: (factId: string) => "same" | "updates" | "contradicts" | "different";
};

async function askedOf(
  env: SessionEnv,
  fact: SessionMemory,
  boundary: MemoryBoundary,
  policy: ResolvePolicy,
  own: SessionVector,
): Promise<{ readonly asked: Cluster[]; readonly joins: Cluster | null; readonly scanCut: boolean }> {
  const { near, truncated } = await env.uow.memories.neighbours(
    boundary,
    own.vector,
    own.model,
    policy.candidates * NEIGHBOURS_PER_CANDIDATE,
    fact.id,
    NEIGHBOUR_SCAN_BOUND,
  );
  if (truncated) {
    console.warn(`memory resolution: fact ${fact.id} was compared with the newest ${NEIGHBOUR_SCAN_BOUND} embedded facts of its boundary only`);
  }
  const clusters = await clustersOf(env, near, boundary);
  const nearest = clusters[0];
  if (nearest !== undefined && nearest.similarity >= policy.sameAbove) {
    return { asked: [], joins: nearest, scanCut: truncated };
  }
  return {
    asked: clusters.filter((cluster) => cluster.similarity >= policy.askAbove).slice(0, policy.candidates),
    joins: null,
    scanCut: truncated,
  };
}

async function askJudge(
  env: SessionEnv,
  fact: SessionMemory,
  context: ResolveContext,
  own: SessionVector | null,
): Promise<Verdicts | "unresolved" | "capped" | null> {
  const judge = fact.sessionType === null || fact.sessionType === undefined ? null : await context.judgeOf(env, fact.tenant, fact.sessionType);
  const [boundary, policy] = await context.boundaryOf(env, fact);
  if (judge === null || boundary === null || own === null || (await env.uow.memories.sameStatement(boundary, fact.statement, fact.id)).length > 0) {
    await env.uow.commit();
    return null;
  }
  const { asked, joins } = await askedOf(env, fact, boundary, policy, own);
  await env.uow.commit();
  if (joins !== null || asked.length === 0) {
    return null;
  }
  const byId = new Map(asked.map((cluster) => [cluster.current.id, cluster] as const));
  const input: ResolveInput = {
    statement: fact.statement,
    facts: [...byId.entries()].map(([factId, cluster]) => [factId, cluster.current.kind, cluster.current.statement] as const),
  };
  let outcome: OperationOutcome<AiResolution>;
  try {
    outcome = await runResolveMemory(input, {
      tenant: boundary.tenant,
      sessionId: NO_SESSION,
      timelineId: "",
      trigger: OperationTrigger.Background,
      node: OPERATIONS["memory.resolve"].id,
      operations: judge.operations,
      main: judge.main,
      client: env.client as IAiGenerator,
      caller: boundary.ownerId ? AiCallerSchema.parse({ id: boundary.ownerId }) : SYSTEM_CALLER,
      redact: env.screen ?? null,
      prompts: env.prompts ?? null,
      history: operationHistoryOf(env.uow),
      sideBudget: { cap: judge.cap, spent: () => context.judgeTokens },
      now: () => env.clock.now(),
      report: async (event) => {
        if (event.kind === OperationEventKind.Started) {
          return;
        }
        const owner = await turnOwnerOf(env.uow, boundary.tenant, fact.sourceTurnId);
        const run = owner === null ? event.run : { ...event.run, ...owner, timelineId: fact.timelineId };
        await recordOperationRun(tenantScope(env, boundary.tenant), run, event.attempts, env.clock.now());
      },
    });
  } catch (error) {
    console.warn(`memory resolution: the judge failed on fact ${fact.id}`, error);
    return "unresolved";
  }
  context.judgeTokens += outcome.attempts.reduce((total, attempt) => total + attempt.usage.total_tokens, 0);
  await env.uow.commit();
  if (outcome.run.status === OperationRunStatus.Skipped) {
    return outcome.run.skipReason === OperationSkipReason.BudgetSpent ? "capped" : null;
  }
  const resolution = outcome.value;
  if (resolution === undefined) {
    console.warn(`memory resolution: the judge made no answer for fact ${fact.id}: ${outcome.error?.code ?? "none"}`);
    return "unresolved";
  }
  return { answered: new Set(byId.keys()), verdictOf: (factId) => aiResolutionVerdict(resolution, factId) };
}

async function lockedUnresolved(env: SessionEnv, fact: SessionMemory, context: ResolveContext): Promise<SessionMemory | null> {
  const sharing = await context.sharingBoundary(env, fact);
  if (sharing !== null) {
    await env.uow.memories.lockBoundary(memoryBoundaryLockKey(sharing));
  }
  const [row] = await env.uow.memories.lockEach([fact.id]);
  return row === undefined || row.clusterId !== null || row.supersededBy !== null ? null : row;
}

async function buried(env: SessionEnv, fact: SessionMemory, context: ResolveContext): Promise<boolean> {
  const sharing = await context.sharingBoundary(env, fact);
  if (sharing !== null && fact.origin === MemoryOrigin.Extracted && (await tombstoned(env.uow, sharing, [fact.statement])).size > 0) {
    await forget(env, fact);
    return true;
  }
  return false;
}

export async function resolveMemory(
  env: SessionEnv,
  fact: SessionMemory,
  options: {
    readonly context?: ResolveContext | null;
    readonly vector?: SessionVector | null;
  } = {},
): Promise<MemoryResolution> {
  const context = options.context ?? new ResolveContext();
  const own = options.vector ?? null;
  const asked = await askJudge(env, fact, context, own);
  if (asked === "unresolved" || asked === "capped") {
    return { action: "unresolved", judged: asked === "unresolved" };
  }
  const result = await applyResolution(env, fact, context, own, asked);
  await env.uow.commit();
  return result;
}

async function applyResolution(
  env: SessionEnv,
  candidate: SessionMemory,
  context: ResolveContext,
  own: SessionVector | null,
  verdicts: Verdicts | null,
): Promise<MemoryResolution> {
  const fact = await lockedUnresolved(env, candidate, context);
  if (fact === null) {
    return { action: "deferred" };
  }
  if (await buried(env, fact, context)) {
    return { action: "tombstoned" };
  }
  const judged = verdicts !== null;
  const [boundary, policy] = await context.boundaryOf(env, fact);
  if (boundary === null || own === null) {
    await join(env, fact, newId());
    return { action: "own", clusterId: fact.clusterId };
  }
  const same = await env.uow.memories.sameStatement(boundary, fact.statement, fact.id);
  if (same.length > 0) {
    await join(env, fact, same[0]?.clusterId || newId(), boundary);
    return { action: "joined", clusterId: fact.clusterId, judged };
  }
  const { asked, joins, scanCut: cut } = await askedOf(env, fact, boundary, policy, own);
  const scanCut = cut ? { scanCut: true } : {};
  if (joins !== null) {
    await join(env, fact, joins.clusterId, boundary);
    return { action: "joined", clusterId: fact.clusterId, judged, ...scanCut };
  }
  if (asked.length === 0 || (await context.judgeOf(env, fact.tenant, fact.sessionType ?? "")) === null) {
    await join(env, fact, newId());
    return { action: "new", clusterId: fact.clusterId, judged, ...scanCut };
  }
  if (verdicts === null || asked.some((cluster) => !verdicts.answered.has(cluster.current.id))) {
    return { action: "deferred", judged, ...scanCut };
  }
  for (const cluster of asked) {
    const verdict = verdicts.verdictOf(cluster.current.id);
    if (verdict === "different") {
      continue;
    }
    if (verdict === "same") {
      await join(env, fact, cluster.clusterId, boundary);
      return { action: "judged_same", clusterId: cluster.clusterId, judged, ...scanCut };
    }
    const personCurrent = cluster.current.origin !== MemoryOrigin.Extracted;
    if (personCurrent && fact.origin === MemoryOrigin.Extracted) {
      await join(env, fact, cluster.clusterId, boundary);
      return { action: "member", clusterId: cluster.clusterId, judged, ...scanCut };
    }
    fact.clusterId = cluster.clusterId;
    const superseded = await supersede(env, fact, cluster);
    await carryTags(env, fact, cluster.clusterId, boundary);
    return { action: "updated", clusterId: cluster.clusterId, superseded, judged, ...scanCut };
  }
  await join(env, fact, newId());
  return { action: "new", clusterId: fact.clusterId, judged, ...scanCut };
}

async function forget(env: SessionEnv, fact: SessionMemory): Promise<void> {
  await env.uow.memories.remove(fact.id);
  await recordRemoval(env, [fact], { by: null });
  await reinstate(env, [fact.id]);
}

export function needsResolving(fact: SessionMemory, embedded: ReadonlySet<string>): boolean {
  return embedded.has(fact.id) && fact.clusterId === null && fact.supersededBy === null;
}

export type StatementResolution = {
  readonly claimed: number;
  readonly joined: number;
  readonly started: number;
  readonly tombstoned: number;
};

export async function resolveMemoriesByStatement(
  env: SessionEnv,
  options: { readonly tenant?: string | null; readonly limit?: number } = {},
): Promise<StatementResolution> {
  const facts = [...(await env.uow.memories.claimUnresolved(options.limit ?? 200, options.tenant ?? null))];
  await env.uow.commit();
  const context = new ResolveContext();
  const outcome = { claimed: facts.length, joined: 0, started: 0, tombstoned: 0 };
  for (const candidate of facts) {
    const fact = await lockedUnresolved(env, candidate, context);
    if (fact === null) {
      await env.uow.commit();
      continue;
    }
    if (await buried(env, fact, context)) {
      outcome.tombstoned += 1;
    } else {
      const [boundary] = await context.boundaryOf(env, fact);
      const same = boundary === null ? [] : await env.uow.memories.sameStatement(boundary, fact.statement, fact.id);
      const cluster = same.find((one) => one.clusterId !== null)?.clusterId ?? null;
      if (boundary !== null && cluster !== null) {
        await join(env, fact, cluster, boundary);
        outcome.joined += 1;
      } else {
        await join(env, fact, newId());
        outcome.started += 1;
      }
    }
    await env.uow.commit();
  }
  return outcome;
}

export async function drainStatementResolution(
  env: SessionEnv,
  options: { readonly tenant?: string | null; readonly limit?: number; readonly maxPasses?: number } = {},
): Promise<StatementResolution & { readonly passes: number }> {
  const total = { claimed: 0, joined: 0, started: 0, tombstoned: 0, passes: 0 };
  while (total.passes < (options.maxPasses ?? 20)) {
    const pass = await resolveMemoriesByStatement(env, options);
    await env.uow.commit();
    if (pass.claimed === 0) {
      break;
    }
    total.passes += 1;
    total.claimed += pass.claimed;
    total.joined += pass.joined;
    total.started += pass.started;
    total.tombstoned += pass.tombstoned;
  }
  return total;
}
