/**
 * The mikro repositories of what search is built on: `MikroSessionTurnEdgeRepository`, `MikroSessionVectorRepository` and
 * `MikroEmbeddingJobRepository` (`ISessionTurnEdgeRepository`, `ISessionVectorRepository`, `IEmbeddingJobRepository`).
 *
 * A vector and a job belong to an owner in another table (an edge, a turn summary, a memory fact) and have no foreign key to
 * it, so whatever removes an owner calls `dropOwners` here (or a session's delete removes them by session). The queries that need
 * the owner or the session join them: nothing of either is copied onto a vector.
 *
 * Over PostgreSQL `claim` is `FOR UPDATE SKIP LOCKED`; over the SQLite family there is one writer and the clause is nothing.
 */

import {
  EMBEDDING_MAX_ATTEMPTS,
  type EmbeddingJob,
  embeddingAttemptLimit,
  EmbeddingJobState,
  type SessionTurnEdge,
  type SessionVector,
  type TurnEdgeKind,
  type VectorModality,
  type VectorOwnerKind,
} from "@agent-harness/sessions";
import type {
  ClaimLease,
  IEmbeddingJobRepository,
  ISessionTurnEdgeRepository,
  ISessionVectorRepository,
  SummarySource,
  VectorScan,
} from "@agent-harness/sessions/repositories/Embeddings";
import type { Visibility } from "@agent-harness/sessions/Access";
import { EmbeddingClaimEntity, EmbeddingJobEntity, SessionTurnEdgeEntity, SessionVectorEntity } from "../Entities";
import type { MikroUnit } from "../Unit";
import { decodeVector, type VectorBytes } from "../VectorCodec";
import { edgeFilters, fileUnitFilters, summaryFilters } from "./Search";
import { allOf, run, select, visibilityClause } from "./Support";
import type { Sql } from "./Support";

/** The most ids in one `IN` list: well under every database's limit on parameters. */
const CHUNK = 400;

function chunks<T>(items: readonly T[]): T[][] {
  const out: T[][] = [];
  for (let start = 0; start < items.length; start += CHUNK) {
    out.push(items.slice(start, start + CHUNK));
  }
  return out;
}

/** Remove the vectors and the jobs of these owners of one kind: what removing the owners themselves owes. */
export async function dropOwners(unit: MikroUnit, ownerKind: VectorOwnerKind, ownerIds: readonly string[]): Promise<void> {
  for (const ids of chunks(ownerIds)) {
    await unit.delete(SessionVectorEntity, { ownerKind, ownerId: { $in: ids } });
    await unit.delete(EmbeddingJobEntity, { ownerKind, ownerId: { $in: ids } });
    await unit.delete(EmbeddingClaimEntity, { ownerKind, ownerId: { $in: ids } });
  }
}

/** The owner has no live claim (`idColumn` is its id in the query): the condition a claim's select adds. */
export function unclaimed(ownerKind: VectorOwnerKind, idColumn: string, lease: ClaimLease): Sql {
  return {
    text: `not exists (select 1 from embedding_claims c where c.owner_kind = ? and c.owner_id = ${idColumn} and c.claimed_until > ?)`,
    params: [ownerKind, lease.at.getTime()],
  };
}

/**
 * Claim these owners for `lease`, in the unit that selected them (under their row locks, over PostgreSQL, so no other unit
 * selected them too). Claims past their end are cleared first, so a dead embedder's owners are taken again.
 */
export async function takeClaims(unit: MikroUnit, ownerKind: VectorOwnerKind, ownerIds: readonly string[], lease: ClaimLease): Promise<void> {
  await run(unit, "delete from embedding_claims where claimed_until <= ?", [lease.at.getTime()]);
  for (const ids of chunks(ownerIds)) {
    await run(
      unit,
      `insert into embedding_claims (owner_kind, owner_id, claimed_by, claimed_until) values ${ids.map(() => "(?, ?, ?, ?)").join(", ")}
       on conflict (owner_kind, owner_id) do update set claimed_by = excluded.claimed_by, claimed_until = excluded.claimed_until`,
      ids.flatMap((id) => [ownerKind, id, lease.by, lease.until.getTime()]),
    );
  }
}

/**
 * The statements that remove the vectors and the jobs of every owner of a session, by table name (the owners' tables are
 * other repositories'). Run before the owners' rows go: the jobs are found through them. Facts, edges, turn summaries.
 */
export async function dropSessionOwners(unit: MikroUnit, sessionId: string): Promise<void> {
  await run(
    unit,
    "delete from embedding_jobs where owner_kind = 'memory_fact' and owner_id in (select id from session_memories where session_id = ?)",
    [sessionId],
  );
  await run(
    unit,
    "delete from embedding_jobs where owner_kind = 'edge' and owner_id in (select turn_id || ':' || edge from session_turn_edges where session_id = ?)",
    [sessionId],
  );
  await run(
    unit,
    "delete from embedding_jobs where owner_kind = 'turn_summary' and owner_id in (select id from session_turn_summaries where session_id = ?)",
    [sessionId],
  );
  await run(
    unit,
    "delete from embedding_jobs where owner_kind = 'file_unit' and owner_id in (select id from session_file_units where session_id = ?)",
    [sessionId],
  );
  await run(unit, "delete from session_vectors where session_id = ?", [sessionId]);
  await run(unit, "delete from session_turn_edges where session_id = ?", [sessionId]);
}

export class MikroSessionTurnEdgeRepository implements ISessionTurnEdgeRepository {
  constructor(private readonly unit: MikroUnit) {}

  async add(edge: SessionTurnEdge): Promise<void> {
    await this.unit.insert(SessionTurnEdgeEntity, edge);
  }

  async put(edge: SessionTurnEdge): Promise<boolean> {
    const held = await this.unit.one<SessionTurnEdge>(SessionTurnEdgeEntity, { turnId: edge.turnId, edge: edge.edge });
    if (held === null) {
      await this.unit.insert(SessionTurnEdgeEntity, edge);
      return true;
    }
    if (held.messageId === edge.messageId && held.role === edge.role) {
      return false;
    }
    await dropOwners(this.unit, "edge", [`${edge.turnId}:${edge.edge}`]);
    await this.unit.update(SessionTurnEdgeEntity, { turnId: edge.turnId, edge: edge.edge }, { role: edge.role, messageId: edge.messageId });
    return true;
  }

  async ofTurn(turnId: string): Promise<readonly SessionTurnEdge[]> {
    return await this.unit.rows<SessionTurnEdge>(SessionTurnEdgeEntity, { turnId }, { orderBy: { edge: "asc" } });
  }

  async ofSession(sessionId: string, visible: Visibility | null = null): Promise<readonly SessionTurnEdge[]> {
    const allowed = visibilityClause(this.unit.dialect, visible, "s");
    const rows = await select<{ turn_id: string; edge: string; session_id: string; tenant: string; role: string; message_id: string }>(
      this.unit,
      `select e.turn_id, e.edge, e.session_id, e.tenant, e.role, e.message_id
         from session_turn_edges e
         join sessions s on s.id = e.session_id
         join session_turns t on t.id = e.turn_id
        where e.session_id = ? and ${allowed.text}
        order by coalesce(t.started_at, 0) asc, t.id asc, e.edge asc`,
      [sessionId, ...allowed.params],
    );
    return rows.map((row) => ({
      turnId: row.turn_id,
      edge: row.edge as TurnEdgeKind,
      sessionId: row.session_id,
      tenant: row.tenant,
      role: row.role,
      messageId: row.message_id,
    }));
  }

  async removeOfTurn(turnId: string): Promise<number> {
    const edges = await this.ofTurn(turnId);
    await dropOwners(
      this.unit,
      "edge",
      edges.map((edge) => `${edge.turnId}:${edge.edge}`),
    );
    return await this.unit.delete(SessionTurnEdgeEntity, { turnId });
  }
}

type VectorRow = {
  owner_kind: string;
  owner_id: string;
  tenant: string;
  session_id: string;
  part_index: number | string;
  chunk_index: number | string;
  modality: string;
  model: string;
  dimensions: number | string;
  vector: VectorBytes;
  embedded_at: number | string | null;
};

const VECTOR_COLUMNS =
  "v.owner_kind, v.owner_id, v.tenant, v.session_id, v.part_index, v.chunk_index, v.modality, v.model, v.dimensions, v.vector, v.embedded_at";

function vectorOf(row: VectorRow): SessionVector {
  return {
    ownerKind: row.owner_kind as VectorOwnerKind,
    ownerId: row.owner_id,
    tenant: row.tenant,
    sessionId: row.session_id,
    partIndex: Number(row.part_index),
    chunkIndex: Number(row.chunk_index),
    modality: row.modality as VectorModality,
    model: row.model,
    dimensions: Number(row.dimensions),
    vector: decodeVector(row.vector),
    embeddedAt: row.embedded_at === null ? null : new Date(Number(row.embedded_at)),
  };
}

export class MikroSessionVectorRepository implements ISessionVectorRepository {
  /** `afterWrite`: what an index that keeps its own copy of a vector does once the row is written, in the same unit (`PgvectorIndex`). */
  constructor(
    private readonly unit: MikroUnit,
    private readonly afterWrite: ((vector: SessionVector) => Promise<void>) | null = null,
  ) {}

  async write(vector: SessionVector): Promise<void> {
    const key = {
      ownerKind: vector.ownerKind,
      ownerId: vector.ownerId,
      model: vector.model,
      partIndex: vector.partIndex,
      chunkIndex: vector.chunkIndex,
    };
    vector.embeddedAt ??= this.unit.now();
    vector.dimensions = vector.vector.length;
    await this.unit.delete(SessionVectorEntity, key);
    await this.unit.insert(SessionVectorEntity, vector);
    await this.afterWrite?.(vector);
  }

  async ofOwner(ownerKind: VectorOwnerKind, ownerId: string): Promise<readonly SessionVector[]> {
    return await this.unit.rows<SessionVector>(
      SessionVectorEntity,
      { ownerKind, ownerId },
      { orderBy: [{ partIndex: "asc" }, { chunkIndex: "asc" }, { model: "asc" }] },
    );
  }

  async ofOwners(ownerKind: VectorOwnerKind, ownerIds: readonly string[], model: string | null = null): Promise<readonly SessionVector[]> {
    const found: SessionVector[] = [];
    for (const ids of chunks(ownerIds)) {
      found.push(
        ...(await this.unit.rows<SessionVector>(
          SessionVectorEntity,
          model === null ? { ownerKind, ownerId: { $in: ids } } : { ownerKind, ownerId: { $in: ids }, model },
        )),
      );
    }
    return found;
  }

  async ownersWithVectors(ownerKind: VectorOwnerKind, ownerIds: readonly string[]): Promise<ReadonlySet<string>> {
    const have = new Set<string>();
    for (const ids of chunks(ownerIds)) {
      const rows = await select<{ owner_id: string }>(
        this.unit,
        `select distinct owner_id from session_vectors where owner_kind = ? and owner_id in (${ids.map(() => "?").join(", ")})`,
        [ownerKind, ...ids],
      );
      for (const row of rows) {
        have.add(row.owner_id);
      }
    }
    return have;
  }

  async copyOwner(ownerKind: VectorOwnerKind, fromOwnerId: string, toOwnerId: string, sessionId: string): Promise<number> {
    const own = await this.ofOwner(ownerKind, fromOwnerId);
    for (const vector of own) {
      await this.write({ ...vector, ownerId: toOwnerId, sessionId });
    }
    return own.length;
  }

  async deleteOfOwner(ownerKind: VectorOwnerKind, ownerId: string): Promise<number> {
    return await this.unit.delete(SessionVectorEntity, { ownerKind, ownerId });
  }

  async deleteOfOwnerExcept(ownerKind: VectorOwnerKind, ownerId: string, model: string): Promise<number> {
    return await this.unit.delete(SessionVectorEntity, { ownerKind, ownerId, model: { $ne: model } });
  }

  async modelCounts(tenant: string, ownerKind: VectorOwnerKind): Promise<Readonly<Record<string, number>>> {
    const rows = await select<{ model: string; n: number | string }>(
      this.unit,
      "select model, count(distinct owner_id) as n from session_vectors where tenant = ? and owner_kind = ? group by model",
      [tenant, ownerKind],
    );
    const counts: Record<string, number> = {};
    for (const row of rows) {
      counts[row.model] = Number(row.n);
    }
    return counts;
  }

  async scan(query: VectorScan): Promise<readonly SessionVector[]> {
    const { joins, where } = historyCandidates(this.unit, query);
    const rows = await select<VectorRow>(
      this.unit,
      `select ${VECTOR_COLUMNS}
         from session_vectors v${joins}
        where v.tenant = ? and v.owner_kind = ? and v.model = ? and v.dimensions = ?
          ${query.sessionId == null ? "" : "and v.session_id = ?"} and ${where.text}
        order by v.embedded_at desc, v.owner_id asc, v.part_index asc, v.chunk_index asc
        limit ?`,
      [query.tenant, query.ownerKind, query.model, query.dimensions, ...(query.sessionId == null ? [] : [query.sessionId]), ...where.params, query.limit],
    );
    return rows.map(vectorOf);
  }
}

/**
 * The candidate set of a history query, in SQL, shared by every index: the vectors joined to their sessions under the caller's
 * visibility and (edges, summaries) to the owner's turn for the candidate filters. `joins` follows `from session_vectors v`; `where` is
 * the condition to add to the tenant, kind, model and size. An index ranks only what this lets through.
 */
export function historyCandidates(
  unit: MikroUnit,
  query: Pick<VectorScan, "visible" | "candidates" | "ownerKind">,
): { readonly joins: string; readonly where: Sql } {
  const { joins, filters } = candidateJoins(unit, query);
  return { joins: ` join sessions s on s.id = v.session_id${joins}`, where: allOf([visibilityClause(unit.dialect, query.visible ?? null, "s"), ...filters]) };
}

/**
 * What joins the vector to its owner (a turn, or a file unit and its file), for the candidate filters: an edge's owner id is `turnId:edge` (split at the colon, so
 * both halves are primary-key lookups), a summary's is the summary's id. Facts have no turn: no candidate filter applies.
 */
function candidateJoins(unit: MikroUnit, query: Pick<VectorScan, "candidates" | "ownerKind">): { readonly joins: string; readonly filters: Sql[] } {
  const candidates = query.candidates;
  if (candidates == null) {
    return { joins: "", filters: [] };
  }
  if (query.ownerKind === "edge") {
    const colon = unit.dialect === "postgres" ? "strpos(v.owner_id, ':')" : "instr(v.owner_id, ':')";
    return {
      joins: ` join session_turn_edges e on e.turn_id = substr(v.owner_id, 1, ${colon} - 1) and e.edge = substr(v.owner_id, ${colon} + 1) join session_turns t on t.id = e.turn_id`,
      filters: edgeFilters(unit, candidates),
    };
  }
  if (query.ownerKind === "turn_summary") {
    return {
      joins: " join session_turn_summaries u on u.id = v.owner_id join session_turns t on t.id = u.turn_id",
      filters: summaryFilters(unit, candidates),
    };
  }
  if (query.ownerKind === "file_unit") {
    // a unit's vector reaches the unit and its live file: a vector whose unit or file is gone is no candidate
    return {
      joins: " join session_file_units u on u.id = v.owner_id join session_files f on f.id = u.file_id and f.deleted_at is null",
      filters: fileUnitFilters(unit, candidates),
    };
  }
  return { joins: "", filters: [] };
}

type JobRow = {
  owner_kind: string;
  owner_id: string;
  tenant: string;
  model: string;
  attempts: number | string;
  last_error: string | null;
  state: string;
  enqueued_at: number | string | null;
};

function jobOf(row: JobRow): EmbeddingJob {
  return {
    ownerKind: row.owner_kind as VectorOwnerKind,
    ownerId: row.owner_id,
    tenant: row.tenant,
    model: row.model,
    attempts: Number(row.attempts),
    lastError: row.last_error,
    state: row.state as EmbeddingJobState,
    enqueuedAt: row.enqueued_at === null ? null : new Date(Number(row.enqueued_at)),
  };
}

export class MikroEmbeddingJobRepository implements IEmbeddingJobRepository {
  constructor(private readonly unit: MikroUnit) {}

  async enqueue(job: EmbeddingJob): Promise<void> {
    const at = (job.enqueuedAt ?? this.unit.now()).getTime();
    const same = "embedding_jobs.state = 'pending' and embedding_jobs.model = excluded.model";
    await run(
      this.unit,
      `insert into embedding_jobs (owner_kind, owner_id, tenant, model, attempts, last_error, state, enqueued_at)
       values (?, ?, ?, ?, 0, null, 'pending', ?)
       on conflict (owner_kind, owner_id) do update set
         tenant = excluded.tenant,
         attempts = case when ${same} then embedding_jobs.attempts else 0 end,
         last_error = case when ${same} then embedding_jobs.last_error else null end,
         enqueued_at = case when ${same} then embedding_jobs.enqueued_at else excluded.enqueued_at end,
         model = excluded.model,
         state = 'pending'`,
      [job.ownerKind, job.ownerId, job.tenant, job.model, at],
    );
  }

  async get(ownerKind: VectorOwnerKind, ownerId: string): Promise<EmbeddingJob | null> {
    return await this.unit.one<EmbeddingJob>(EmbeddingJobEntity, { ownerKind, ownerId });
  }

  async claim(ownerKind: VectorOwnerKind, limit: number, maxAttempts: number, lease: ClaimLease): Promise<readonly EmbeddingJob[]> {
    const tries = embeddingAttemptLimit(maxAttempts);
    // a pending job past the limit (lowered since it was tried) is given up on, not left pending for ever
    await run(this.unit, "update embedding_jobs set state = ? where owner_kind = ? and state = ? and attempts >= ?", [
      EmbeddingJobState.GivenUp,
      ownerKind,
      EmbeddingJobState.Pending,
      tries,
    ]);
    const free = unclaimed(ownerKind, "embedding_jobs.owner_id", lease);
    const rows = await select<JobRow>(
      this.unit,
      `select owner_kind, owner_id, tenant, model, attempts, last_error, state, enqueued_at
         from embedding_jobs
        where owner_kind = ? and state = ? and attempts < ? and ${free.text}
        order by enqueued_at asc, owner_id asc
        limit ?${this.unit.lockClause("skip")}`,
      [ownerKind, EmbeddingJobState.Pending, tries, ...free.params, limit],
    );
    await takeClaims(this.unit, ownerKind, rows.map((row) => row.owner_id), lease);
    return rows.map(jobOf);
  }

  async releaseClaims(by: string): Promise<void> {
    await this.unit.delete(EmbeddingClaimEntity, { claimedBy: by });
  }

  async lockJobs(ownerKind: VectorOwnerKind, ownerIds: readonly string[]): Promise<readonly EmbeddingJob[]> {
    const found: EmbeddingJob[] = [];
    for (const ids of chunks([...ownerIds].sort())) {
      const rows = await select<JobRow>(
        this.unit,
        `select owner_kind, owner_id, tenant, model, attempts, last_error, state, enqueued_at
           from embedding_jobs
          where owner_kind = ? and owner_id in (${ids.map(() => "?").join(", ")})
          order by owner_id asc${this.unit.lockClause("skip")}`,
        [ownerKind, ...ids],
      );
      found.push(...rows.map(jobOf));
    }
    return found;
  }

  async recordAttempt(
    ownerKind: VectorOwnerKind,
    ownerId: string,
    tenant: string,
    model: string,
    error: string | null,
    maxAttempts: number,
  ): Promise<EmbeddingJob> {
    const limit = embeddingAttemptLimit(maxAttempts);
    const first = 1 >= limit ? EmbeddingJobState.GivenUp : EmbeddingJobState.Pending;
    await run(
      this.unit,
      `insert into embedding_jobs (owner_kind, owner_id, tenant, model, attempts, last_error, state, enqueued_at)
       values (?, ?, ?, ?, 1, ?, ?, ?)
       on conflict (owner_kind, owner_id) do update set
         model = excluded.model,
         attempts = embedding_jobs.attempts + 1,
         last_error = excluded.last_error,
         state = case when embedding_jobs.attempts + 1 >= ? then 'given_up' else 'pending' end`,
      [ownerKind, ownerId, tenant, model, error, first, this.unit.now().getTime(), limit],
    );
    const job = await this.get(ownerKind, ownerId);
    if (job === null) {
      throw new Error("an embedding job just written is gone");
    }
    return job;
  }

  async markDone(ownerKind: VectorOwnerKind, ownerId: string, note: string | null = null): Promise<void> {
    await this.unit.update(EmbeddingJobEntity, { ownerKind, ownerId }, { state: EmbeddingJobState.Done, lastError: note });
  }

  async giveUp(ownerKind: VectorOwnerKind, ownerId: string, error: string | null): Promise<void> {
    await this.unit.update(EmbeddingJobEntity, { ownerKind, ownerId }, { state: EmbeddingJobState.GivenUp, lastError: error });
  }

  async requeue(
    model: string,
    options: { readonly tenant?: string | null; readonly ownerKind?: VectorOwnerKind | null; readonly maxAttempts?: number } = {},
  ): Promise<number> {
    const exhausted = { state: EmbeddingJobState.Pending, attempts: { $gte: embeddingAttemptLimit(options.maxAttempts ?? EMBEDDING_MAX_ATTEMPTS) } };
    const where: Record<string, unknown>[] = [{ $or: [{ model: { $ne: model } }, { state: EmbeddingJobState.GivenUp }, exhausted] }];
    if (options.tenant != null) {
      where.push({ tenant: options.tenant });
    }
    if (options.ownerKind != null) {
      where.push({ ownerKind: options.ownerKind });
    }
    return await this.unit.update(EmbeddingJobEntity, { $and: where }, {
      model,
      attempts: 0,
      lastError: null,
      state: EmbeddingJobState.Pending,
    });
  }

  async statusCounts(
    tenant: string,
    ownerKind: VectorOwnerKind | null = null,
    maxAttempts: number = EMBEDDING_MAX_ATTEMPTS,
  ): Promise<Readonly<Record<EmbeddingJobState, number>>> {
    // a pending job past the limit counts as given up, as the claim will make it
    const rows = await select<{ state: string; n: number | string }>(
      this.unit,
      `select s.state as state, count(*) as n from (
          select case when state = ? and attempts >= ? then ? else state end as state
            from embedding_jobs where tenant = ?${ownerKind === null ? "" : " and owner_kind = ?"}
        ) s group by s.state`,
      [
        EmbeddingJobState.Pending,
        embeddingAttemptLimit(maxAttempts),
        EmbeddingJobState.GivenUp,
        tenant,
        ...(ownerKind === null ? [] : [ownerKind]),
      ],
    );
    const counts: Record<EmbeddingJobState, number> = { pending: 0, done: 0, given_up: 0 };
    for (const row of rows) {
      counts[row.state as EmbeddingJobState] = Number(row.n);
    }
    return counts;
  }

  async remove(ownerKind: VectorOwnerKind, ownerId: string): Promise<void> {
    await this.unit.delete(EmbeddingJobEntity, { ownerKind, ownerId });
  }

  async fileUnitSources(unitIds: readonly string[]): Promise<readonly SummarySource[]> {
    const found: SummarySource[] = [];
    for (const ids of chunks(unitIds)) {
      const rows = await select<{ id: string; tenant: string; session_id: string; label: string; text: string }>(
        this.unit,
        `select u.id, u.tenant, u.session_id, u.label, u.text
           from session_file_units u join session_files f on f.id = u.file_id
          where f.deleted_at is null and u.id in (${ids.map(() => "?").join(", ")})`,
        ids,
      );
      found.push(...rows.map((row) => ({ id: row.id, tenant: row.tenant, sessionId: row.session_id, content: `${row.label}\n${row.text}` })));
    }
    return found;
  }

  async summarySources(summaryIds: readonly string[]): Promise<readonly SummarySource[]> {
    const found: SummarySource[] = [];
    for (const ids of chunks(summaryIds)) {
      const rows = await select<{ id: string; tenant: string; session_id: string; content: string }>(
        this.unit,
        `select id, tenant, session_id, content from session_turn_summaries where id in (${ids.map(() => "?").join(", ")})`,
        ids,
      );
      found.push(...rows.map((row) => ({ id: row.id, tenant: row.tenant, sessionId: row.session_id, content: row.content })));
    }
    return found;
  }
}
