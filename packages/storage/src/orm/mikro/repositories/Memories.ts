
import { normalStatement, tagsMatch } from "@agent-harness/core";
import { SessionRefused } from "@agent-harness/sessions/services";
import type { MemoryBoundary } from "@agent-harness/sessions/MemoryBoundary";
import {
  cosine,
  EMBEDDING_MAX_ATTEMPTS,
  embeddingAttemptLimit,
  type MemoryVisibility,
  type SessionMemory,
  type SessionMemoryChange,
  type SessionMemoryTombstone,
  type SessionVector,
  sessionMemoryBare,
} from "@agent-harness/sessions";
import { rankChannels, SCAN_BOUND } from "@agent-harness/sessions/search/Rank";
import {
  type MemoryAudience,
  type MemoryHit,
  type MemoryQuery,
  jsPattern,
  memoryHit,
  memoryScopeEmpty,
  queryTerms,
} from "@agent-harness/sessions/MemoryQuery";
import type { ISessionMemoryRepository, MemoryPageCursor, MemorySearchPage, Neighbours } from "@agent-harness/sessions/repositories/Memories";
import { statementHash } from "@agent-harness/sessions/MemoryTombstones";
import { EventType } from "@agent-harness/event-bus";
import { emitEvent } from "./Emit";
import { SessionMemoryChangeEntity, SessionMemoryEntity, SessionMemoryTombstoneEntity, SessionVectorEntity } from "../Entities";
import type { MikroUnit, ReadOptions, Where } from "../Unit";
import { grepScan } from "@agent-harness/sessions/search/Grep";
import type { IVectorIndex } from "@agent-harness/sessions/repositories/VectorIndex";
import type { ClaimLease } from "@agent-harness/sessions/repositories/Embeddings";
import { dropOwners, takeClaims, unclaimed } from "./Embeddings";
import { byIds, inList, select, without } from "./Support";

export const MAX_SCAN = SCAN_BOUND;

const OLDEST_FIRST = { createdAt: "asc", id: "asc" } as const;

export { cosine };

function visibleTypes(
  audience: MemoryAudience,
  types: ReadonlyMap<string, MemoryVisibility>,
): { readonly whole: string[]; readonly owned: string[] } {
  const whole = [...types].filter(([, visibility]) => visibility === "tenant").map(([code]) => code).sort();
  const owned = [...types].filter(([, visibility]) => visibility === "owner").map(([code]) => code).sort();
  if (audience.privileged) {
    return { whole: [...whole, ...owned].sort(), owned: [] };
  }
  return { whole, owned: audience.ownerId !== null ? owned : [] };
}

const newestFirst = (a: SessionMemory, b: SessionMemory): number => {
  const left = a.createdAt?.getTime() ?? Number.NEGATIVE_INFINITY;
  const right = b.createdAt?.getTime() ?? Number.NEGATIVE_INFINITY;
  return right - left || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
};

const afterCursor = (cursor: MemoryPageCursor): Where => ({
  $or: [{ createdAt: { $gt: cursor[0] } }, { createdAt: cursor[0], id: { $gt: cursor[1] } }],
});

export class MikroSessionMemoryRepository implements ISessionMemoryRepository {
  constructor(
    private readonly unit: MikroUnit,
    private readonly index: IVectorIndex,
  ) {}

  private async facts(where: Where, options: ReadOptions = {}): Promise<SessionMemory[]> {
    return await this.unit.rows<SessionMemory>(SessionMemoryEntity, where, options);
  }

  async add(memory: SessionMemory): Promise<void> {
    if (typeof memory.tenant !== "string" || memory.tenant === "") {
      throw new SessionRefused("tenant_required", "a fact belongs to a tenant: it cannot be written without one");
    }
    memory.createdAt ??= this.unit.now();
    memory.statementHash = statementHash(memory.statement);
    await this.unit.insert(SessionMemoryEntity, memory);
  }

  async get(memoryId: string, options: { readonly lock?: boolean } = {}): Promise<SessionMemory | null> {
    return await this.unit.one<SessionMemory>(SessionMemoryEntity, { id: memoryId }, options.lock === true ? "update" : undefined);
  }

  async save(memory: SessionMemory): Promise<void> {
    await this.unit.update(SessionMemoryEntity, { id: memory.id }, without(memory, "id"));
  }

  async setEmbeddingModel(memoryIds: readonly string[], model: string): Promise<void> {
    if (memoryIds.length > 0) {
      await this.unit.update(SessionMemoryEntity, { id: { $in: [...new Set(memoryIds)] } }, { embeddingModel: model });
    }
  }

  async setTags(memoryId: string, tags: readonly string[]): Promise<void> {
    await this.unit.update(SessionMemoryEntity, { id: memoryId }, { tags: [...tags] });
  }

  async setKind(memoryId: string, kind: string): Promise<void> {
    await this.unit.update(SessionMemoryEntity, { id: memoryId }, { kind });
  }

  async carrying(tenant: string, name: string): Promise<readonly SessionMemory[]> {
    const ids = await select<{ id: string }>(
      this.unit,
      "select id from session_memories where tenant = ? and (kind = ? or tags like ?) order by created_at, id",
      [tenant, name, `%${JSON.stringify(name)}%`],
    );
    const found = await byIds<SessionMemory>(this.unit, SessionMemoryEntity, ids.map((row) => row.id));
    return found.filter((memory) => memory.kind === name || memory.tags.includes(name));
  }

  async labelCounts(tenant: string): Promise<ReadonlyMap<string, number>> {
    const rows = await select<{ kind: string; tags: string }>(
      this.unit,
      "select kind, tags from session_memories where tenant = ? and superseded_by is null",
      [tenant],
    );
    const counts = new Map<string, number>();
    for (const row of rows) {
      let tags: unknown = [];
      try {
        tags = JSON.parse(row.tags);
      } catch {
      }
      const names = new Set<string>([row.kind, ...(Array.isArray(tags) ? tags.map((tag) => String(tag)) : [])]);
      for (const name of names) {
        counts.set(name, (counts.get(name) ?? 0) + 1);
      }
    }
    return counts;
  }

  async setCluster(memoryId: string, clusterId: string | null): Promise<void> {
    await this.unit.update(SessionMemoryEntity, { id: memoryId }, { clusterId });
  }

  async setSupersededBy(memoryId: string, supersededBy: string | null, expected: string | null): Promise<number> {
    return await this.unit.update(SessionMemoryEntity, { id: memoryId, supersededBy: expected }, { supersededBy });
  }

  async remove(memoryId: string): Promise<void> {
    await dropOwners(this.unit, "memory_fact", [memoryId]);
    await this.unit.delete(SessionMemoryEntity, { id: memoryId });
  }

  private async vectorsOf(ids: readonly string[], model: string, dimensions: number): Promise<Map<string, SessionVector[]>> {
    const byFact = new Map<string, SessionVector[]>();
    for (let start = 0; start < ids.length; start += 400) {
      const rows = await this.unit.rows<SessionVector>(SessionVectorEntity, {
        ownerKind: "memory_fact",
        ownerId: { $in: ids.slice(start, start + 400) },
        model,
        dimensions,
      });
      for (const row of rows) {
        byFact.set(row.ownerId, [...(byFact.get(row.ownerId) ?? []), row]);
      }
    }
    return byFact;
  }

  async ofSession(sessionId: string): Promise<readonly SessionMemory[]> {
    return await this.facts({ sessionId }, { orderBy: { createdAt: "asc" } });
  }

  async active(sessionId: string): Promise<readonly SessionMemory[]> {
    return (await this.ofSession(sessionId)).filter((memory) => memory.supersededBy === null);
  }

  async addChange(change: SessionMemoryChange): Promise<void> {
    await this.unit.insert(SessionMemoryChangeEntity, change);
    const memoryId = change.memoryIds[0] ?? change.id;
    await emitEvent(this.unit, EventType.MemoryChanged, memoryId, { memory_id: memoryId, change: change.action, change_id: change.id, session_id: change.sessionId });
  }

  async changesOf(sessionId: string): Promise<readonly SessionMemoryChange[]> {
    return await this.unit.rows<SessionMemoryChange>(SessionMemoryChangeEntity, { sessionId }, { orderBy: { at: "asc", id: "asc" } });
  }

  async forgetStatements(sessionId: string, memoryIds: readonly string[]): Promise<void> {
    const gone = new Set(memoryIds);
    for (const change of await this.changesOf(sessionId)) {
      if (change.memoryIds.some((id) => gone.has(id)) && (change.oldStatement !== null || change.newStatement !== null)) {
        await this.unit.update(SessionMemoryChangeEntity, { id: change.id }, { oldStatement: null, newStatement: null });
      }
    }
  }

  async claimUnembedded(limit: number, maxAttempts: number, model: string, lease: ClaimLease): Promise<readonly SessionMemory[]> {
    const free = unclaimed("memory_fact", "m.id", lease);
    const ids = await select<{ id: string }>(
      this.unit,
      `select m.id from session_memories m
        where coalesce((select j.attempts from embedding_jobs j where j.owner_kind = 'memory_fact' and j.owner_id = m.id), 0) < ?
          and (
            not exists (select 1 from session_vectors v where v.owner_kind = 'memory_fact' and v.owner_id = m.id)
            or m.embedding_model <> ?
            or (m.cluster_id is null and m.superseded_by is null)
          )
          and ${free.text}
        order by m.created_at asc, m.id asc
        limit ?${this.unit.lockClause("skip", "m")}`,
      [embeddingAttemptLimit(maxAttempts), model, ...free.params, limit],
    );
    await takeClaims(this.unit, "memory_fact", ids.map((row) => row.id), lease);
    return await byIds<SessionMemory>(this.unit, SessionMemoryEntity, ids.map((row) => row.id));
  }

  async claimUnresolved(limit: number, tenant: string | null = null): Promise<readonly SessionMemory[]> {
    const ids = await select<{ id: string }>(
      this.unit,
      `select m.id from session_memories m
        where m.cluster_id is null and m.superseded_by is null${tenant === null ? "" : " and m.tenant = ?"}
        order by m.created_at asc, m.id asc
        limit ?${this.unit.lockClause("skip", "m")}`,
      tenant === null ? [limit] : [tenant, limit],
    );
    return await byIds<SessionMemory>(this.unit, SessionMemoryEntity, ids.map((row) => row.id));
  }

  async lockBoundary(key: string): Promise<void> {
    if (this.unit.locking) {
      await select(this.unit, "select pg_advisory_xact_lock(hashtextextended(?::text, 0))", [key]);
    }
  }

  private boundaryWhere(boundary: MemoryBoundary): Where[] {
    const clauses: Where[] = [
      { tenant: boundary.tenant },
      { agentRef: boundary.agentRef },
      { teamRef: boundary.teamRef },
      { sessionType: { $in: [...boundary.sessionTypes] } },
    ];
    if (boundary.visibility === "owner") {
      clauses.push({ ownerId: boundary.ownerId });
    }
    return clauses;
  }

  async ofCluster(boundary: MemoryBoundary, clusterId: string): Promise<readonly SessionMemory[]> {
    if (boundary.sessionTypes.length === 0) {
      return [];
    }
    return await this.facts({ $and: [...this.boundaryWhere(boundary), { clusterId }] }, { orderBy: OLDEST_FIRST });
  }

  async unresolvedCopies(boundary: MemoryBoundary, statements: readonly string[]): Promise<readonly SessionMemory[]> {
    const hashes = new Set(statements.map((statement) => statementHash(statement)));
    if (boundary.sessionTypes.length === 0 || hashes.size === 0) {
      return [];
    }
    return await this.facts(
      { $and: [...this.boundaryWhere(boundary), { supersededBy: null }, { clusterId: null }, { statementHash: { $in: [...hashes] } }] },
      { orderBy: OLDEST_FIRST },
    );
  }

  async lockEach(memoryIds: readonly string[]): Promise<readonly SessionMemory[]> {
    if (memoryIds.length === 0) {
      return [];
    }
    return await this.facts({ id: { $in: [...memoryIds] } }, { orderBy: { id: "asc" }, lock: "skip" });
  }

  async supersededByAny(memoryIds: readonly string[]): Promise<readonly SessionMemory[]> {
    if (memoryIds.length === 0) {
      return [];
    }
    return await this.facts({ supersededBy: { $in: [...memoryIds] } }, { orderBy: OLDEST_FIRST });
  }

  private tombstonesOf(boundary: MemoryBoundary, anyTeam: boolean): Where[] {
    return [
      { tenant: boundary.tenant },
      { agentRef: boundary.agentRef },
      { visibility: boundary.visibility },
      { ownerId: boundary.ownerId },
      anyTeam ? { $or: [{ teamRef: boundary.teamRef }, { teamRef: null }] } : { teamRef: boundary.teamRef },
    ];
  }

  async tombstoned(boundary: MemoryBoundary, hashes: readonly string[]): Promise<ReadonlySet<string>> {
    if (hashes.length === 0) {
      return new Set();
    }
    const rows = await this.unit.rows<SessionMemoryTombstone>(SessionMemoryTombstoneEntity, {
      $and: [...this.tombstonesOf(boundary, true), { statementHash: { $in: [...hashes] } }],
    });
    return new Set(rows.map((row) => row.statementHash));
  }

  async addTombstone(tombstone: SessionMemoryTombstone): Promise<void> {
    tombstone.createdAt ??= this.unit.now();
    await this.unit.insert(SessionMemoryTombstoneEntity, tombstone);
  }

  async clearTombstones(boundary: MemoryBoundary, statementHash: string): Promise<number> {
    return await this.unit.delete(SessionMemoryTombstoneEntity, { $and: [...this.tombstonesOf(boundary, false), { statementHash }] });
  }

  async neighbours(
    boundary: MemoryBoundary,
    vector: readonly number[],
    model: string,
    limit: number,
    exclude: string,
    scanLimit: number,
  ): Promise<Neighbours> {
    if (boundary.sessionTypes.length === 0) {
      return { near: [], scanned: 0, truncated: false };
    }
    const found = await this.index.nearest({ vector, model, k: limit, scanLimit, within: { kind: "memory", boundary, exclude } });
    const best = new Map(found.hits.map((hit) => [hit.ownerId, hit.score] as const));
    const nearest = found.hits.map((hit) => [hit.ownerId, hit.score] as const);
    const truncated = found.truncated;
    const facts = await byIds<SessionMemory>(this.unit, SessionMemoryEntity, nearest.map(([id]) => id));
    const near = facts.map((fact) => [fact, best.get(fact.id) ?? 0] as const);
    near.sort((a, b) => b[1] - a[1]);
    return { near, scanned: found.scanned, truncated };
  }

  async sameStatement(boundary: MemoryBoundary, statement: string, exclude: string): Promise<readonly SessionMemory[]> {
    if (boundary.sessionTypes.length === 0) {
      return [];
    }
    return await this.facts({ $and: [...this.boundaryWhere(boundary), { supersededBy: null }, { clusterId: { $ne: null } }, { id: { $ne: exclude } }, { statementHash: statementHash(statement) }] }, { orderBy: OLDEST_FIRST });
  }

  async clusterMembers(clusterIds: readonly string[]): Promise<readonly SessionMemory[]> {
    if (clusterIds.length === 0) {
      return [];
    }
    return await this.facts({ clusterId: { $in: [...clusterIds] }, supersededBy: null }, { orderBy: OLDEST_FIRST });
  }

  async fillTeam(sessionIds: readonly string[], teamRef: string): Promise<number> {
    if (sessionIds.length === 0) {
      return 0;
    }
    return await this.unit.update(SessionMemoryEntity, { sessionId: { $in: [...sessionIds] }, teamRef: null }, { teamRef });
  }

  async tombstones(
    tenant: string,
    options: {
      readonly agentRef?: string | null;
      readonly visibility?: string | null;
      readonly teamRef?: string | null;
      readonly after?: MemoryPageCursor | null;
      readonly limit?: number;
    } = {},
  ): Promise<readonly SessionMemoryTombstone[]> {
    const where: Where[] = [{ tenant }];
    if (options.agentRef != null) {
      where.push({ agentRef: options.agentRef });
    }
    if (options.visibility != null) {
      where.push({ visibility: options.visibility });
    }
    if (options.teamRef != null) {
      where.push({ teamRef: options.teamRef });
    }
    if (options.after != null) {
      where.push(afterCursor(options.after));
    }
    return await this.unit.rows<SessionMemoryTombstone>(
      SessionMemoryTombstoneEntity,
      { $and: where },
      { orderBy: OLDEST_FIRST, limit: options.limit ?? 100 },
    );
  }

  async getTombstone(tombstoneId: string): Promise<SessionMemoryTombstone | null> {
    return await this.unit.one<SessionMemoryTombstone>(SessionMemoryTombstoneEntity, { id: tombstoneId });
  }

  async removeTombstone(tombstoneId: string): Promise<void> {
    await this.unit.delete(SessionMemoryTombstoneEntity, { id: tombstoneId });
  }

  async embeddingStatus(tenant: string, maxAttempts: number = EMBEDDING_MAX_ATTEMPTS): Promise<readonly [number, number, Readonly<Record<string, number>>]> {
    const waiting = async (tried: "<" | ">="): Promise<number> => {
      const [row] = await select<{ n: number | string }>(
        this.unit,
        `select count(*) as n from session_memories m
          where m.tenant = ?
            and not exists (select 1 from session_vectors v where v.owner_kind = 'memory_fact' and v.owner_id = m.id)
            and coalesce((select j.attempts from embedding_jobs j where j.owner_kind = 'memory_fact' and j.owner_id = m.id), 0) ${tried} ?`,
        [tenant, embeddingAttemptLimit(maxAttempts)],
      );
      return Number(row?.n ?? 0);
    };
    const pending = await waiting("<");
    const givenUp = await waiting(">=");
    const models = await select<{ model: string; n: number | string }>(
      this.unit,
      `select v.model as model, count(distinct v.owner_id) as n
         from session_vectors v join session_memories m on m.id = v.owner_id
        where v.owner_kind = 'memory_fact' and m.tenant = ?
        group by v.model`,
      [tenant],
    );
    const byModel: Record<string, number> = {};
    for (const row of models) {
      byModel[row.model] = Number(row.n);
    }
    return [pending, givenUp, byModel];
  }

  async page(
    tenant: string,
    options: {
      readonly sessionId?: string | null;
      readonly agentRef?: string | null;
      readonly ownerId?: string | null;
      readonly after?: MemoryPageCursor | null;
      readonly limit?: number;
    } = {},
  ): Promise<readonly SessionMemory[]> {
    const where: Where[] = [{ tenant }];
    if (options.sessionId != null) {
      where.push({ sessionId: options.sessionId });
    }
    if (options.agentRef != null) {
      where.push({ agentRef: options.agentRef });
    }
    if (options.ownerId != null) {
      where.push({ ownerId: options.ownerId });
    }
    if (options.after != null) {
      where.push(afterCursor(options.after));
    }
    return await this.facts({ $and: where }, { orderBy: OLDEST_FIRST, limit: options.limit ?? 100 });
  }

  async byExternalKey(sessionId: string, key: string): Promise<SessionMemory | null> {
    return await this.unit.one<SessionMemory>(SessionMemoryEntity, { sessionId, externalKey: key });
  }

  async requeue(model: string, tenant: string | null = null): Promise<number> {
    const stale = await select<{ id: string }>(
      this.unit,
      `select m.id from session_memories m
        where ${tenant === null ? "true" : "m.tenant = ?"}
          and (
            exists (select 1 from session_vectors v where v.owner_kind = 'memory_fact' and v.owner_id = m.id and v.model <> ?)
            or m.embedding_model <> ?
            or (
              not exists (select 1 from session_vectors v where v.owner_kind = 'memory_fact' and v.owner_id = m.id)
              and coalesce((select j.attempts from embedding_jobs j where j.owner_kind = 'memory_fact' and j.owner_id = m.id), 0) > 0
            )
          )`,
      tenant === null ? [model, model] : [tenant, model, model],
    );
    await dropOwners(this.unit, "memory_fact", stale.map((row) => row.id));
    return stale.length;
  }

  async search(
    tenant: string,
    query: MemoryQuery,
    audience: MemoryAudience,
    visibleTypeMap: ReadonlyMap<string, MemoryVisibility>,
    queryVector: readonly number[] | null,
    model: string | null,
    timeoutSeconds: number,
    ownSessionId: string | null = null,
  ): Promise<MemorySearchPage> {
    const { whole, owned } = visibleTypes(audience, visibleTypeMap);
    if (ownSessionId === null && (memoryScopeEmpty(query.scope) || (whole.length === 0 && owned.length === 0))) {
      return { hits: [], truncated: false };
    }
    const vector = queryVector !== null && model !== null ? [...queryVector] : null;
    const match = query.match;
    let pattern: RegExp | null = null;
    if (match.pattern !== null) {
      try {
        pattern = jsPattern(match.pattern);
      } catch (error) {
        throw new SessionRefused("bad_pattern", `the pattern is not a regular expression: ${(error as Error).message}`);
      }
    }
    const visible: Where[] = [];
    if (whole.length > 0) {
      visible.push({ sessionType: { $in: whole } });
    }
    if (owned.length > 0 && audience.ownerId !== null) {
      visible.push({ sessionType: { $in: owned }, ownerId: audience.ownerId });
    }
    const scope = query.scope;
    let reached: Where | null = visible.length === 0 ? null : { $or: visible };
    const narrowing: Where[] = [];
    for (const [property, values] of [
      ["agentRef", scope.agentRefs],
      ["sessionType", scope.sessionTypes],
      ["ownerId", scope.ownerIds],
      ["sessionId", scope.sessionIds],
      ["teamRef", scope.teamRefs],
    ] as const) {
      if (values !== null) {
        if (values.length === 0) {
          reached = null;
        } else {
          narrowing.push({ [property]: { $in: [...values] } });
        }
      }
    }
    if (memoryScopeEmpty(scope)) {
      reached = null;
    }
    if (reached !== null && narrowing.length > 0) {
      reached = { $and: [reached, ...narrowing] };
    }
    let reach: Where | null = reached;
    if (ownSessionId !== null) {
      reach = reached === null ? { sessionId: ownSessionId } : { $or: [reached, { sessionId: ownSessionId }] };
    }
    if (reach === null) {
      return { hits: [], truncated: false };
    }
    const where: Where[] = [{ tenant }, reach];
    if (!query.includeSuperseded) {
      where.push({ supersededBy: null });
    }
    if (query.kinds !== null && query.kinds !== undefined) {
      where.push({ kind: { $in: [...query.kinds] } });
    }
    if (query.since !== null) {
      where.push({ createdAt: { $gte: query.since } });
    }
    let found = await this.facts({ $and: where }, { orderBy: { createdAt: "desc", id: "asc" }, limit: MAX_SCAN });
    const truncated = found.length >= MAX_SCAN;
    if (match.keywords.length > 0) {
      const keywords = match.keywords.map((keyword) => keyword.toLowerCase());
      found = found.filter((memory) => {
        const statement = memory.statement.toLowerCase();
        return match.keywordsMode === "any"
          ? keywords.some((keyword) => statement.includes(keyword))
          : keywords.every((keyword) => statement.includes(keyword));
      });
    }
    if (pattern !== null) {
      const scanned = await grepScan(found, (memory) => memory.statement, pattern, { rows: MAX_SCAN, timeoutMs: timeoutSeconds * 1000 }, found.length);
      if (scanned.stopped !== null && scanned.stopped.reason === "timeout") {
        throw new SessionRefused("search_timeout", `the pattern took longer than ${timeoutSeconds} seconds over the facts; use a simpler pattern`);
      }
      found = scanned.matches.map(({ item }) => item);
    }
    if (query.tags.length > 0) {
      found = found.filter((memory) => tagsMatch(memory.tags, query.tags, query.tagsMode));
    }
    const newest = [...found].sort(newestFirst);
    if (match.text === null) {
      return { hits: newest.slice(0, query.limit).map((memory) => memoryHit(sessionMemoryBare(memory))), truncated };
    }
    const vectors =
      vector !== null && model !== null
        ? await this.vectorsOf(newest.map((memory) => memory.id), model, vector.length)
        : new Map<string, SessionVector[]>();
    const similarityOf = (memory: SessionMemory): number | null => {
      const own = vectors.get(memory.id);
      if (vector === null || own === undefined) {
        return null;
      }
      return Math.max(...own.map((one) => cosine(vector, one.vector)));
    };
    const semanticOnly = match.mode === "semantic" && vector !== null;
    const hits = rankChannels({
      items: newest,
      textOf: (memory) => memory.statement,
      similarityOf,
      terms: queryTerms(match.text),
      limit: query.limit,
      words: !semanticOnly,
      semantic: true,
    }).map(({ item, score, relevance, similarity }) =>
      memoryHit(sessionMemoryBare(item), { score, relevance, similarity }),
    );
    return { hits, truncated };
  }
}
