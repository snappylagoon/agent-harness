/**
 * A new fact linked to the same fact's cluster in its sharing boundary: `resolveMemory` (deduplication.md, layer 2).
 *
 * Each session keeps its own fact row (its provenance, removed with it); identity is a **cluster**, a `clusterId` its
 * members share, with no row of its own. Its **current fact** is its newest active member, a person's (`manual`, `edited`)
 * before an extracted one (`currentFirst`). The embedder resolves a fact right after it embeds it, in the same unit
 * (`embedPendingMemories`); nothing else does, and no turn waits for it. It is **not** one unit with the embedding: the judge is asked
 * with no lock and no unit open, then the boundary's advisory lock, the fact's row lock and the writes are one short unit (see
 * the lock order in `SessionEmbedding.ts`).
 *
 * - **The boundary** (`memoryBoundary`): its type's visibility as its tenant sees it. A `session` fact, a fact of a type
 *   whose `memory.resolve.enabled` is off, and a fact with no scope are each a cluster of their own.
 * - **Near-identical** (cosine to a neighbour at or above `sameAbove`, or an equal `normalStatement`): it joins that
 *   neighbour's cluster, with no model call.
 * - **Uncertain** (the nearest clusters above `askAbove`, at most `candidates`): one `memoryResolve` call on the host's
 *   judge. `same`: it joins. `updates` or `contradicts`: it joins and supersedes the cluster's extracted members. A
 *   person's fact is never superseded by extraction: it joins as a member and supersedes nothing. No `SessionMemoryChange`.
 * - **Otherwise**, and with no judge: a cluster of its own.
 * - **No embedder**: `resolveMemoriesByStatement` (below) clusters by `normalStatement` alone.
 * - **Tags carry over**: a fact that supersedes members takes their tags, and whenever a fact joins a cluster the
 *   cluster's current fact holds the union of its active members' tags (inside the boundary).
 * - **A tombstoned statement is not kept**: an extracted fact whose statement a tombstone of its boundary holds is removed,
 *   under the boundary's lock, before anything else, with a `removed` change by no one.
 * - **Only the fact's current boundary is read and written.**
 * - **A judge that fails** leaves the fact unresolved (`clusterId` null) with one embedder attempt more.
 * - **Two embedders never start twin clusters**: each applies its answer under the boundary's advisory lock, looking again at the
 *   equal statements and the nearest clusters; a cluster the judge was not asked about that has appeared since defers the fact
 *   (`deferred`: nothing written, nothing charged) to the next pass.
 * - **The judge has the host's screen, a caller and an allowance.** Its text goes through `env.screen`; it is called for the owner of
 *   the fact's boundary, else for a system caller; and `judge.options.maxOperationTokens` is the most tokens it may use in one
 *   embedder pass (`ResolveContext`): with that spent a fact is left unresolved, without a call (an attempt more, no failure).
 * - **The judge is a run of `memory.resolve`** (`runOperation`, trigger `background`): its settings, executor chain and budget are the run's, and
 *   the run, its attempts and their usage-ledger rows (purpose `memory.resolve`, the table's id) are the tenant's: no turn, `NO_SESSION`.
 */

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
import type { ResolveInput } from "@agent-harness/agent/operations/Chat";
import { OperationRunStatus, OperationSkipReason, OperationTrigger } from "@agent-harness/core/operations/Run";
import type { AiResolution } from "@agent-harness/core/operations/Results";
import { aiResolutionVerdict } from "@agent-harness/core/operations/Results";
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
import { recordRemoval, reinstate, visibleTypes } from "./SessionMemoryForget";
import type { SessionEnv } from "./Support";

/** Who the judge is called for when its boundary has no owner. */
const SYSTEM_CALLER: AiCaller = AiCallerSchema.parse({ id: `system:${OPERATIONS["memory.resolve"].id}`, kind: AiCallerKind.Service });
/** As the embedder's: the tenant's spend, no session's. */
export { NO_SESSION };
/** Facts read per cluster the judge may see: several nearest facts can be one cluster's. */
export const NEIGHBOURS_PER_CANDIDATE = 4;
/**
 * The most embedded facts of a boundary one resolution compares a new fact with: the newest. A boundary of a hundred thousand
 * facts is not read whole for each fact resolved; when the bound cuts, the resolution says so (`MemoryResolution.scanCut`, the
 * log, `EmbedOutcome.scanCut`) and an older near-duplicate may not be found (an equal statement always is: it is an indexed lookup).
 */
export const NEIGHBOUR_SCAN_BOUND = 2000;

/**
 * own: no boundary, or off; joined: near-identical, unasked; judged_same / updated: the judge's same, or update or
 * contradiction (the members it superseded); member: an extracted update of a person's fact, which stays current; new:
 * nothing near enough, no judge, or the judge said different; unresolved: the judge failed; tombstoned: an extracted fact
 * whose statement was removed everywhere in its boundary, removed again; deferred: the fact was gone, busy or already resolved
 * when the boundary's lock was taken, or a cluster the judge was not asked about had appeared: nothing is written, nothing charged.
 */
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

/** What resolving one fact did. */
export type MemoryResolution = {
  readonly action: ResolveAction;
  readonly clusterId?: string | null;
  /** The members the fact now stands for (`updated` only). */
  readonly superseded?: readonly string[];
  /** Whether the judge was called. */
  readonly judged?: boolean;
  /** Whether the neighbour scan stopped at `NEIGHBOUR_SCAN_BOUND`: older facts of the boundary were not compared. */
  readonly scanCut?: boolean;
};

/**
 * The judge a type's `memory.resolve` settings give: the `operations` settings the run resolves its chain, prompt and knobs from, and
 * the most tokens it may use in one pass (`budget.max_tokens`). None when resolution is off or has no chat executor with a model
 * (`inherit` is the operations' `model`): the fact is then a cluster of its own.
 */
export type ResolveJudge = {
  readonly operations: OperationsSettings | undefined;
  /** The agent's main model, which an `inherit` executor falls back to: the operations' own `model`. */
  readonly main: string;
  readonly cap: number | null;
};

/** The judge `config` (a type's layer) asks for, or null: no chat executor with a model, or resolution is off. */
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

/** What one embedder pass reads once per tenant and type: the types' visibilities, the `resolve` policies and the judges. */
export class ResolveContext {
  private readonly visibilities = new Map<string, Map<string, MemoryVisibility>>();

  private readonly policies = new Map<string, ResolvePolicy>();

  private readonly judges = new Map<string, ResolveJudge | null>();

  /** Tokens the judge has used in this pass: what the judge's `cap` (`budget.max_tokens`) is counted against. */
  judgeTokens = 0;

  /** The type's judge, or null (read once per pass, like the policy). */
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

  /**
   * The fact's sharing boundary as its tenant's types' visibilities are now, whatever its type's `resolve` says: the lock
   * it is resolved under, and where its tombstones are.
   */
  async sharingBoundary(env: SessionEnv, fact: SessionMemory): Promise<MemoryBoundary | null> {
    if (fact.sessionType === null || fact.sessionType === undefined) {
      return null;
    }
    return memoryBoundary(fact, await this.visibilityOf(env, fact.tenant));
  }

  /** The fact's boundary (null: it is its own cluster) and its type's policy. */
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

/**
 * The clusters of the nearest facts, nearest first, each with its current fact and its active members inside `boundary`:
 * a member outside it (its type's visibility narrowed since it was linked) is neither.
 */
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

/**
 * `fact` stands where the cluster's members stood: each active extracted member names it in `supersededBy`, by a write that
 * only succeeds while the member is still active (an edit or a removal may have got to it first: that one wins and the member is
 * not taken). A person's fact is never superseded here. Only `supersededBy`, `clusterId` and `tags` are written.
 */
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
    // what stands in its place keeps what it was tagged with
    fact.tags = mergedTags(fact.tags, member.tags);
  }
  await env.uow.memories.setCluster(fact.id, fact.clusterId);
  await env.uow.memories.setTags(fact.id, fact.tags);
  return superseded;
}

/** `fact` in the cluster; in a boundary, the cluster's current fact then holds every active member's tags. */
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

/**
 * The union of the cluster's active members' tags (inside `boundary`), `fact` among them, on its current fact
 * (`currentFirst`): what any of them was tagged with, a search by tag finds through the fact it shows.
 */
async function carryTags(env: SessionEnv, fact: SessionMemory, clusterId: string, boundary: MemoryBoundary): Promise<void> {
  const members = (await env.uow.memories.clusterMembers([clusterId])).filter(
    (member) => memoryBoundaryHolds(boundary, member) && member.id !== fact.id,
  );
  members.push(fact);
  const current = [...members].sort(byCurrentFirst)[0];
  if (current === undefined) {
    return;
  }
  // the current fact is read again under its row lock (skipping one another unit holds: the next join carries the tags), and
  // only its tags are written, merged into what they are now: a concurrent edit of them is never overwritten
  const [row] = await env.uow.memories.lockEach([current.id]);
  if (row === undefined) {
    return;
  }
  const union = mergedTags(row.tags, ...members.map((member) => member.tags));
  if (union.length !== row.tags.length || union.some((tag, index) => tag !== row.tags[index])) {
    await env.uow.memories.setTags(current.id, union);
  }
}

/**
 * What the judge said of the clusters it was asked about (by their current fact's id), asked before any lock is taken.
 * `answered`: the ids it was shown; a cluster that turns up later, under the lock, was not asked and defers the fact.
 */
type Verdicts = {
  readonly answered: ReadonlySet<string>;
  readonly verdictOf: (factId: string) => "same" | "updates" | "contradicts" | "different";
};

/** The clusters near `fact`: the one that joins it unasked, when one is near enough, else the ones the judge is to be asked about. */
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

/**
 * Ask the judge about `fact`, **holding no lock and no open unit**: the reads that find out whether it has to be asked end
 * (commit) before the call, and the call's usage is recorded in a unit of its own, committed. null: it need not be asked (an
 * equal statement or a near-identical fact joins unasked, no judge, nothing uncertain, no vector); "unresolved": it failed.
 * What it answers is applied under the boundary's lock by `applyResolution`, which looks again at what is there.
 */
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
    // the tenant's run: no session, no turn. It never throws for the model's failure; a throw is the store's, and leaves the fact unresolved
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
      // the pass's allowance (`budget.max_tokens`): the LLM leg only
      sideBudget: { cap: judge.cap, spent: () => context.judgeTokens },
      now: () => env.clock.now(),
      // billed, so recorded now and kept whatever becomes of the resolution
      report: async (event) => {
        await recordOperationRun(tenantScope(env, boundary.tenant), event.run, event.attempts, env.clock.now());
      },
    });
  } catch (error) {
    // the judge's failure, whatever it is, leaves the fact unresolved and never fails the pass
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

/**
 * The boundary's advisory lock, then `fact` read again under its row lock (skipping one another unit holds): null when it is
 * gone, busy, or no longer unresolved (another embedder, or an edit, got to it first). Both locks end with the unit.
 */
async function lockedUnresolved(env: SessionEnv, fact: SessionMemory, context: ResolveContext): Promise<SessionMemory | null> {
  const sharing = await context.sharingBoundary(env, fact);
  if (sharing !== null) {
    await env.uow.memories.lockBoundary(memoryBoundaryLockKey(sharing));
  }
  const [row] = await env.uow.memories.lockEach([fact.id]);
  return row === undefined || row.clusterId !== null || row.supersededBy !== null ? null : row;
}

/** An extracted `fact` a tombstone of its boundary holds is removed. Whether it was. Under the boundary's lock. */
async function buried(env: SessionEnv, fact: SessionMemory, context: ResolveContext): Promise<boolean> {
  const sharing = await context.sharingBoundary(env, fact);
  if (sharing !== null && fact.origin === MemoryOrigin.Extracted && (await tombstoned(env.uow, sharing, [fact.statement])).size > 0) {
    await forget(env, fact);
    return true;
  }
  return false;
}

/**
 * Link `fact` (embedded, active, no cluster) to the same fact's cluster in its boundary, or start one, as **short units of its
 * own, committed here**: first the judge is asked (when it has to be) with no lock held, then, under the boundary's advisory
 * lock and the fact's row lock, what is there is looked at again (an equal statement, the nearest facts) and the answer applied.
 * Two embedders never start twin clusters: the second, under the lock, sees the first's. A fact gone, busy or resolved
 * meanwhile is `deferred`, not charged. Never raises on the judge: a failure leaves the fact unresolved, and says so.
 */
export async function resolveMemory(
  env: SessionEnv,
  fact: SessionMemory,
  options: {
    readonly context?: ResolveContext | null;
    /** The fact's vector (its model and size travel with it): none, and the fact is a cluster of its own. */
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
    // a cluster the judge was not asked about is here now (another embedder resolved a near fact meanwhile): not decided
    // without it, and no twin cluster is started: the next pass asks again
    return { action: "deferred", judged, ...scanCut };
  }
  // nearest first: the first one the judge links wins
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
      // extraction never outranks a person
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

/**
 * An extracted fact a tombstone holds, removed as a removal removes one: by no one, with what it superseded (the
 * journal's `max_items`) active again.
 */
async function forget(env: SessionEnv, fact: SessionMemory): Promise<void> {
  await env.uow.memories.remove(fact.id);
  await recordRemoval(env, [fact], { by: null });
  await reinstate(env, [fact.id]);
}

/** Whether the embedder resolves `fact` in this pass: it has a vector (`embedded` holds the ids that do), no cluster, and nobody superseded it. */
export function needsResolving(fact: SessionMemory, embedded: ReadonlySet<string>): boolean {
  return embedded.has(fact.id) && fact.clusterId === null && fact.supersededBy === null;
}

/** What one `resolveMemoriesByStatement` pass did. */
export type StatementResolution = {
  /** Facts taken: active, with no cluster. */
  readonly claimed: number;
  /** Joined the cluster of the same statement. */
  readonly joined: number;
  /** Started a cluster of their own (nothing the same, or no boundary). */
  readonly started: number;
  /** Extracted facts removed because a tombstone of their boundary holds their statement. */
  readonly tombstoned: number;
};

/**
 * Resolve without an embedder (the host's `embedding: none`): each active fact with no cluster joins the cluster of the same
 * `normalStatement` in its sharing boundary, or starts a cluster of its own. No vector, no judge, no contradiction detection; a
 * fact with no scope, or of a type that does not resolve, is a cluster of its own, as with the embedder. One tenant's when
 * `tenant` is given. At most `limit` facts (200 by default); call again while `claimed` is not 0. Idempotent: a resolved fact is
 * never taken again. Never raises on a model: there is none.
 *
 * **Short units, the embedder's lock order** (see the module header of `SessionEmbedding.ts`): the facts are read (and the read
 * committed), then each is resolved in a unit of its own, committed here: its boundary's advisory lock, then its row lock (skipping
 * one another unit holds: it is left for the next call), then the writes. Two units that both resolve a boundary's facts
 * serialise on the advisory lock and the second sees the first's clusters, so twin clusters are never started.
 */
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

/** `resolveMemoriesByStatement` until nothing is left to take (at most `maxPasses`, 20 by default), a commit after each pass. The sum. */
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
