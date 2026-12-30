
import { FileIngestError, FileIngestState, IngestEventKind, ingestSources, ingestTarget } from "@agent-harness/sessions";
import type { ISessionUnitOfWork, SessionFile, SessionFileBlob } from "@agent-harness/sessions";
import { SessionFileEntity } from "../Entities";
import type { MikroUnit } from "../Unit";
import { MikroSessionFileUnits } from "./FileUnits";
import { run, select } from "./Support";

type ISessionFiles = ISessionUnitOfWork["sessionFiles"];
type ClaimLease = Parameters<ISessionFiles["claimIngest"]>[2];
type IngestPatch = Parameters<ISessionFiles["setIngest"]>[1];
type IngestCounts = Awaited<ReturnType<ISessionFiles["ingestCounts"]>>;

export class MikroSessionFiles implements ISessionFiles {
  private readonly units: MikroSessionFileUnits;

  constructor(private readonly unit: MikroUnit) {
    this.units = new MikroSessionFileUnits(unit);
  }

  async add(file: SessionFile): Promise<void> {
    file.createdAt ??= this.unit.now();
    await this.unit.insert(SessionFileEntity, file);
  }

  async get(id: string): Promise<SessionFile | null> {
    return await this.unit.one<SessionFile>(SessionFileEntity, { id });
  }

  async listBySession(sessionId: string, options: { readonly includeDeleted?: boolean } = {}): Promise<SessionFile[]> {
    const where = options.includeDeleted === true ? { sessionId } : { sessionId, deletedAt: null };
    return await this.unit.rows<SessionFile>(SessionFileEntity, where, { orderBy: { createdAt: "asc", id: "asc" } });
  }

  async countBySession(sessionId: string): Promise<number> {
    return await this.unit.count(SessionFileEntity, { sessionId, deletedAt: null });
  }

  async setMessage(id: string, messageId: string): Promise<void> {
    await this.unit.update(SessionFileEntity, { id }, { messageId });
  }

  async markDeleted(id: string, at: Date): Promise<void> {
    await this.unit.update(SessionFileEntity, { id }, { deletedAt: at });
  }

  async countRefs(tenant: string, sha256: string): Promise<number> {
    // Legacy Windows case/trailing-dot aliases must also count. Any non-ASCII
    // tenant with the same hash is retained conservatively across DB collations.
    const nonAscii = this.unit.dialect === "postgres" ? "octet_length(blob_tenant) <> length(blob_tenant)" : "length(cast(blob_tenant as blob)) <> length(blob_tenant)";
    const statement = [
      "select count(*) as n from (",
      "select tenant as blob_tenant from session_files where sha256 = ? and deleted_at is null",
      "union all select tenant as blob_tenant from automation_artifacts where sha256 = ?",
      "union all select tenant as blob_tenant from automation_artifact_writes where sha256 = ? and phase not in ('attached', 'cleaned', 'cleanup_required')",
      "union all select tenant as blob_tenant from browser_automation_records where sha256 = ? and kind = 'capture' and phase in ('staged', 'stored', 'ready')",
      "union all select tenant as blob_tenant from computer_automation_records where sha256 = ? and kind = 'capture' and phase in ('staged', 'stored', 'ready')",
      "union all select (tenant || '~' || plugin || '~' || collection) as blob_tenant from plugin_files where sha256 = ?",
      ") blob_refs where lower(rtrim(blob_tenant, '. ')) = lower(rtrim(?, '. ')) or " + nonAscii,
    ].join(" ");
    const found = await select<{ n: number | string }>(this.unit, statement, [...Array.from({ length: 6 }, () => sha256), tenant]);
    return Number(found[0]?.n ?? 0);
  }

  async deleteForSession(sessionId: string): Promise<SessionFileBlob[]> {
    const rows = await this.unit.rows<SessionFile>(SessionFileEntity, { sessionId });
    await this.units.deleteForSession(sessionId);
    await this.unit.delete(SessionFileEntity, { sessionId });
    const blobs = new Map<string, SessionFileBlob>();
    for (const row of rows) {
      blobs.set(`${row.tenant}\n${row.sha256}\n${row.storeKey}`, { tenant: row.tenant, sha256: row.sha256, storeKey: row.storeKey });
    }
    const unreferenced: SessionFileBlob[] = [];
    for (const blob of blobs.values()) {
      if ((await this.countRefs(blob.tenant, blob.sha256)) === 0) {
        unreferenced.push(blob);
      }
    }
    return unreferenced;
  }

  async unreferenced(limit: number, after?: SessionFileBlob): Promise<SessionFileBlob[]> {
    const cursor = after === undefined ? "" : " and (f.tenant > ? or (f.tenant = ? and f.sha256 > ?) or (f.tenant = ? and f.sha256 = ? and f.store_key > ?))";
    const values = after === undefined ? [] : [after.tenant, after.tenant, after.sha256, after.tenant, after.sha256, after.storeKey];
    const rows = await select<{ tenant: string; sha256: string; store_key: string }>(
      this.unit,
      `select distinct f.tenant, f.sha256, f.store_key from session_files f
       where not exists (select 1 from session_files l where l.tenant = f.tenant and l.sha256 = f.sha256 and l.deleted_at is null)
       ${cursor} order by f.tenant, f.sha256, f.store_key limit ?`,
      [...values, limit],
    );
    return rows.map((row) => ({ tenant: row.tenant, sha256: row.sha256, storeKey: row.store_key }));
  }

  async purgeByBlob(tenant: string, storeKey: string): Promise<number> {
    const rows = await this.unit.rows<SessionFile>(SessionFileEntity, { tenant, storeKey });
    for (const row of rows) {
      if (row.deletedAt === null || (await this.countRefs(tenant, row.sha256)) > 0) {
        return 0;
      }
    }
    for (const row of rows) {
      await this.units.deleteForFile(row.id);
    }
    return await this.unit.delete(SessionFileEntity, { tenant, storeKey });
  }

  async claimIngest(limit: number, maxAttempts: number, lease: ClaimLease): Promise<SessionFile[]> {
    const now = lease.at.getTime();
    await run(
      this.unit,
      `update session_files set ingest_attempts = ingest_attempts + 1, ingest_state = ?, ingest_claimed_by = null, ingest_claimed_until = null
        where ingest_state = ? and ingest_claimed_until <= ? and deleted_at is null`,
      [ingestTarget({ kind: IngestEventKind.Lapse }), ...ingestSources({ kind: IngestEventKind.Lapse }), now],
    );
    await run(
      this.unit,
      "update session_files set ingest_state = ?, ingest_error = coalesce(ingest_error, ?) where ingest_state = ? and ingest_attempts >= ?",
      [ingestTarget({ kind: IngestEventKind.GiveUp }), FileIngestError.GivenUp, ...ingestSources({ kind: IngestEventKind.GiveUp }), maxAttempts],
    );
    const rows = await select<{ id: string }>(
      this.unit,
      `select id from session_files
        where ingest_state = ? and ingest_attempts < ? and deleted_at is null
        order by created_at asc, id asc
        limit ?${this.unit.lockClause("skip")}`,
      [...ingestSources({ kind: IngestEventKind.Claim }), maxAttempts, limit],
    );
    const ids = rows.map((row) => row.id);
    if (ids.length === 0) {
      return [];
    }
    await this.unit.update(SessionFileEntity, { id: { $in: ids } }, {
      ingestState: ingestTarget({ kind: IngestEventKind.Claim }),
      ingestClaimedBy: lease.by,
      ingestClaimedUntil: lease.until,
    });
    return await this.unit.rows<SessionFile>(SessionFileEntity, { id: { $in: ids } }, { orderBy: [{ createdAt: "asc" }, { id: "asc" }] });
  }

  async lockIngest(ids: readonly string[]): Promise<SessionFile[]> {
    if (ids.length === 0) {
      return [];
    }
    return await this.unit.rows<SessionFile>(SessionFileEntity, { id: { $in: [...ids] } }, { orderBy: { id: "asc" }, lock: "skip" });
  }

  async setIngest(id: string, patch: IngestPatch): Promise<void> {
    await this.unit.update(SessionFileEntity, { id }, patch);
  }

  async recordIngestFailure(id: string, error: string, maxAttempts: number): Promise<SessionFile | null> {
    await run(
      this.unit,
      `update session_files set ingest_attempts = ingest_attempts + 1, ingest_error = ?, ingest_claimed_by = null, ingest_claimed_until = null,
              ingest_state = case when ingest_attempts + 1 >= ? then ? else ? end
        where id = ?`,
      [error, maxAttempts, ingestTarget({ kind: IngestEventKind.Fail, exhausted: true }), ingestTarget({ kind: IngestEventKind.Fail, exhausted: false }), id],
    );
    return await this.get(id);
  }

  async releaseIngest(by: string): Promise<void> {
    await this.unit.update(SessionFileEntity, { ingestClaimedBy: by, ingestState: { $in: [...ingestSources({ kind: IngestEventKind.Lapse })] } }, {
      ingestState: ingestTarget({ kind: IngestEventKind.Lapse }),
      ingestClaimedBy: null,
      ingestClaimedUntil: null,
    });
  }

  async ingestCounts(tenant: string): Promise<IngestCounts> {
    const states = await select<{ state: string; n: number | string }>(
      this.unit,
      "select ingest_state as state, count(*) as n from session_files where tenant = ? and deleted_at is null group by ingest_state",
      [tenant],
    );
    const errors = await select<{ error: string; n: number | string }>(
      this.unit,
      "select ingest_error as error, count(*) as n from session_files where tenant = ? and deleted_at is null and ingest_error is not null group by ingest_error",
      [tenant],
    );
    const byState = Object.fromEntries(Object.values(FileIngestState).map((state) => [state, 0])) as Record<FileIngestState, number>;
    for (const row of states) {
      byState[row.state as FileIngestState] = Number(row.n);
    }
    return { byState, byError: Object.fromEntries(errors.map((row) => [row.error, Number(row.n)])) };
  }
}
