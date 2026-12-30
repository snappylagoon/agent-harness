import type { Database, DatabaseOptions } from "bun:sqlite";
import { join } from "node:path";
import { LocalPaths } from "./LocalPaths";
import { z } from "zod";
import { newId } from "@agent-harness/core/Authoring";
import { FileStoreError } from "./FileStore";

export const LocalBlobPhase = { Empty: "empty", Owned: "owned", Retained: "retained", Deleted: "deleted" } as const;
const proof = z.object({ backendIdentity: z.string().min(1), authorityId: z.string().min(1), generationId: z.string().min(1), objectId: z.string().regex(/^[A-Za-z0-9_-]{1,128}$/) });
const object = z.object({ proof, key: z.string(), bytes: z.number().int().nonnegative(), fileIdentity: z.string().min(1) });
const record = z.discriminatedUnion("phase", [
  z.object({ phase: z.literal(LocalBlobPhase.Empty) }),
  z.object({ phase: z.literal(LocalBlobPhase.Owned), object }),
  z.object({ phase: z.literal(LocalBlobPhase.Retained), object: object.nullable(), reason: z.string() }),
  z.object({ phase: z.literal(LocalBlobPhase.Deleted), object }),
]);
export type LocalBlobRecord = z.infer<typeof record>;
export type LocalBlobClaim = { slot: string; operationId: string; revision: number; record: LocalBlobRecord };
type Row = { record: string; operationId: string | null; revision: number };
const APPLICATION_ID = 0x4148424c;
const isMissing = (error: unknown) => ["ENOENT", "ENOTDIR"].includes(String((error as { code?: unknown })?.code));
const isBusy = (error: unknown) => ["SQLITE_BUSY", "SQLITE_LOCKED"].includes(String((error as { code?: unknown })?.code));

/** Store-local durable exclusion shared by independent application databases.
 * No lease expires. Crashed operations require explicit recovery, never a timer. */
export class LocalBlobOwnership {
  readonly directory: string;
  readonly objects: string;
  private readonly path: string;
  private readonly paths: LocalPaths;
  constructor(root: string) {
    this.paths = new LocalPaths(root);
    this.directory = join(root, ".local-blobs");
    this.objects = join(this.directory, "objects");
    this.path = join(this.directory, "ownership.sqlite");
  }
  private async directories(): Promise<void> {
    for (const directory of [this.directory, this.objects]) {
      await this.paths.directory(directory, true);
    }
    try {
      await this.paths.file(this.path);
    } catch (error) { if (!isMissing(error)) throw error; }
  }
  private async open(options: DatabaseOptions): Promise<Database> {
    const { Database } = await import("bun:sqlite");
    return new Database(this.path, options);
  }
  private initialize(db: Database): void {
    const id = db.query<{ applicationId: number }, []>("SELECT application_id AS applicationId FROM pragma_application_id").get()?.applicationId;
    if (id === APPLICATION_ID) return;
    if (id !== 0 || db.query<{ n: number }, []>("SELECT count(*) AS n FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'").get()?.n !== 0) throw new FileStoreError("store_failed", "local ownership database identity is unverified");
    db.exec("CREATE TABLE local_blobs (slot TEXT PRIMARY KEY, revision INTEGER NOT NULL, operation_id TEXT, record TEXT NOT NULL)");
    db.exec("PRAGMA application_id = " + APPLICATION_ID);
  }
  async read(slot: string): Promise<LocalBlobRecord> {
    try {
      if (await this.paths.file(this.path) === null) return { phase: LocalBlobPhase.Empty };
    } catch (error) { if (isMissing(error)) return { phase: LocalBlobPhase.Empty }; throw error; }
    const db = await this.open({ readonly: true });
    try {
      if (db.query<{ applicationId: number }, []>("SELECT application_id AS applicationId FROM pragma_application_id").get()?.applicationId !== APPLICATION_ID) throw new FileStoreError("store_failed", "local ownership database identity is unverified");
      const row = db.query<Row, [string]>("SELECT record, operation_id AS operationId, revision FROM local_blobs WHERE slot = ?").get(slot);
      return row === null ? { phase: LocalBlobPhase.Empty } : record.parse(JSON.parse(row.record));
    } finally { db.close(); }
  }
  async acquire(slot: string): Promise<LocalBlobClaim> {
    await this.directories();
    const until = performance.now() + 2000;
    for (;;) {
      let db: Database | undefined;
      try {
        db = await this.open({ create: true });
        db.exec("PRAGMA synchronous = FULL; PRAGMA busy_timeout = 0; BEGIN IMMEDIATE");
        this.initialize(db);
        const row = db.query<Row, [string]>("SELECT record, operation_id AS operationId, revision FROM local_blobs WHERE slot = ?").get(slot);
        if (row?.operationId != null) {
          db.exec("ROLLBACK");
        } else {
          const operationId = newId();
          const state = row === null ? { phase: LocalBlobPhase.Empty } as const : record.parse(JSON.parse(row.record));
          const revision = (row?.revision ?? 0) + 1;
          db.query("INSERT INTO local_blobs (slot, revision, operation_id, record) VALUES (?, ?, ?, ?) ON CONFLICT(slot) DO UPDATE SET revision=excluded.revision, operation_id=excluded.operation_id").run(slot, revision, operationId, JSON.stringify(state));
          db.exec("COMMIT");
          return { slot, operationId, revision, record: state };
        }
      } catch (error) {
        try { db?.exec("ROLLBACK"); } catch { /* No native I/O starts without a confirmed claim commit. */ }
        if (!isBusy(error)) throw error;
      } finally { db?.close(); }
      if (performance.now() >= until) throw new FileStoreError("store_failed", "local blob ownership is busy or unconfirmed; its operation never expires automatically");
      await new Promise(resolve => setTimeout(resolve, 10));
    }
  }
  async finish(claim: LocalBlobClaim, state: LocalBlobRecord): Promise<void> {
    const encoded = JSON.stringify(record.parse(state));
    const until = performance.now() + 2000;
    const AckPhase = { BeforeTransaction: "before_transaction", Transaction: "transaction" } as const;
    for (;;) {
      let db: Database | undefined;
      let phase: (typeof AckPhase)[keyof typeof AckPhase] = AckPhase.BeforeTransaction;
      try {
        if (await this.paths.file(this.path) === null) throw new FileStoreError("store_failed", "local ownership database disappeared before acknowledgement");
        db = await this.open({ readwrite: true });
        db.exec("PRAGMA synchronous = FULL; PRAGMA busy_timeout = 0; BEGIN IMMEDIATE");
        phase = AckPhase.Transaction;
        const changed = db.query("UPDATE local_blobs SET record = ?, operation_id = NULL, revision = revision + 1 WHERE slot = ? AND operation_id = ? AND revision = ?").run(encoded, claim.slot, claim.operationId, claim.revision);
        if (changed.changes !== 1) throw new FileStoreError("store_failed", "local blob ownership acknowledgement lost its operation fence");
        db.exec("COMMIT");
        return;
      } catch (error) {
        if (phase === AckPhase.Transaction) {
          try { db!.exec("ROLLBACK"); }
          catch (rollbackError) { throw new AggregateError([error, rollbackError], "local acknowledgement rollback is unconfirmed; operation stays fenced"); }
        }
        if (!isBusy(error) || performance.now() >= until) throw error;
      } finally { db?.close(); }
      // Retry only confirmed contention/rollback, using the SAME operation and
      // revision. Physical work is outside this method and is never repeated.
      await new Promise(resolve => setTimeout(resolve, 10));
    }
  }
  objectPath(objectId: string): string {
    if (!/^[A-Za-z0-9_-]{1,128}$/.test(objectId)) throw new FileStoreError("invalid_key", "invalid local object identity");
    return join(this.objects, objectId, "blob");
  }
}
