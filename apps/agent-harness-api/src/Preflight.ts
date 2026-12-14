import { Database } from "bun:sqlite";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join, resolve } from "node:path";

import { loadPluginsConfig } from "@agent-harness/kernel";
import { SCHEMA_VERSION, SchemaTooNewError, openStorage, preflightSchema, readSchemaVersion } from "@agent-harness/storage";
import type { HostOptions } from "@agent-harness/host";
import { PREFLIGHT_EVENT } from "./PreflightContract";
import type { StorageWitness } from "./PreflightContract";
export { PREFLIGHT_EVENT, PREFLIGHT_NOT_TOLERATED_EXIT } from "./PreflightContract";

// `--check`: what starting this build on this database would change, computed on a copy (docs/API_SERVER.md "Lifecycle", docs/SELF_EDIT.md "Preflight and schema version").

/** Open a database newer than this build understands (the flag `--allow-downgrade` sets it for the storage plugin). */
export const ALLOW_DOWNGRADE_ENV = "AGENT_HARNESS_ALLOW_DOWNGRADE";

/** Thrown by `serve` after it printed a report whose `old_build_tolerates` is false; the program exits with `PREFLIGHT_NOT_TOLERATED_EXIT`. */
export class PreflightNotToleratedError extends Error {
  constructor(readonly report: PreflightReport) {
    super(`preflight: the previous build would not tolerate this migration (${report.reasons.join("; ")})`);
    this.name = "PreflightNotToleratedError";
  }
}

export type PreflightReport = {
  readonly event: typeof PREFLIGHT_EVENT;
  readonly database: string;
  readonly stored_version: number | null;
  readonly build_version: number;
  readonly added_tables: string[];
  readonly added_columns: { readonly table: string; readonly column: string }[];
  readonly dropped_columns: { readonly table: string; readonly column: string }[];
  readonly downgrade_refused: boolean;
  readonly old_build_tolerates: boolean;
  readonly reasons: string[];
};

const FILE_URL = /^(sqlite|libsql):(?![\\/]{2}|:memory:$)([^?#]+)$/i;
/** Private deployment witness: metadata only, after admission/drain; final snapshot still requires OS exit. */
export function readDeploymentWitness(url: string | undefined): StorageWitness {
  const found = url === undefined ? null : FILE_URL.exec(url);
  if (!found || !existsSync(resolve(found[2]!))) throw new Error("deployment_storage_unsupported");
  const db = new Database(resolve(found[2]!), { readonly: true });
  try {
    db.exec("PRAGMA busy_timeout=1000; BEGIN");
    const event = db.query("SELECT seq,id FROM events ORDER BY seq DESC LIMIT 1").get() as { seq: number; id: string } | null;
    const version = db.query("SELECT MAX(version) AS version FROM schema_version").get() as { version: number | null };
    if (!event || !Number.isSafeInteger(event.seq) || typeof event.id !== "string" || !Number.isSafeInteger(version.version)) throw new Error("deployment_witness_unavailable");
    db.exec("COMMIT");
    return { eventSeq: event.seq, eventId: event.id, schemaVersion: version.version! };
  } finally { db.close(); }
}

/** The database url of the storage row of the plugins (a file or its rows); undefined when no row names one. */
export function storageUrlOf(plugins: HostOptions["plugins"]): string | undefined {
  const rows = typeof plugins === "string" ? loadPluginsConfig(plugins).plugins : (plugins ?? []);
  const row = rows.find((one) => one.module.startsWith("@agent-harness/plugin-storage/Storage"));
  const url = (row?.options as { url?: unknown } | undefined)?.url;
  return typeof url === "string" ? url : undefined;
}

/**
 * Before a normal start: refuse a database stamped newer than this build with the typed error. The storage plugin refuses it too, but
 * a plugin that fails to mount only leaves the host without storage (a vaguer message), so the program says it first. Read-only.
 */
export async function refuseSchemaTooNew(url: string | undefined): Promise<void> {
  const found = url === undefined ? null : FILE_URL.exec(url);
  if (found === null || !existsSync(resolve(found[2]!))) {
    return;
  }
  const db = new Database(resolve(found[2]!), { readonly: true });
  try {
    const stored = await readSchemaVersion({ execute: async <T>(sql: string) => db.query(sql).all() as T });
    if (stored !== null && stored > SCHEMA_VERSION) {
      throw new SchemaTooNewError(stored, SCHEMA_VERSION);
    }
  } finally {
    db.close();
  }
}

const copyOf = (file: string, folder: string): void => {
  if (!existsSync(file)) return;
  const db = new Database(file, { readonly: true });
  try { db.exec("PRAGMA busy_timeout=1000"); db.query("VACUUM INTO ?").run(join(folder, basename(file))); }
  finally { db.close(); }
};

/** Run the startup migration on a copy of the database `url` names and report it; the database itself is only read (copied). */
export async function preflight(url: string | undefined, allowDowngrade: boolean): Promise<PreflightReport> {
  const found = url === undefined ? null : FILE_URL.exec(url);
  if (url === undefined || found === null) {
    return { event: PREFLIGHT_EVENT, database: "unsupported", stored_version: null, build_version: SCHEMA_VERSION, added_tables: [], added_columns: [], dropped_columns: [], downgrade_refused: false, old_build_tolerates: false, reasons: ["unsupported storage: a local SQLite file is required"] };
  }
  const folder = mkdtempSync(join(tmpdir(), "agh-preflight-"));
  try {
    const file = resolve(found[2]!);
    copyOf(file, folder);
    const target = join(folder, basename(file)).replaceAll("\\", "/");
    const store = await openStorage(`${found[1]!.toLowerCase()}:${target}`, { allowDowngrade });
    try {
      const plan = await preflightSchema(store);
      let refused = false;
      try {
        await store.createSchema();
      } catch (error) {
        if (!(error instanceof SchemaTooNewError)) {
          throw error;
        }
        refused = true;
      }
      const stored = plan?.storedVersion ?? null;
      const reasons: string[] = [];
      if (refused) {
        reasons.push(`the stored schema version ${stored} is newer than this build's ${SCHEMA_VERSION}`);
      } else if (stored !== null && stored > SCHEMA_VERSION) {
        reasons.push(`the stored schema version ${stored} is above this build's ${SCHEMA_VERSION}: opened with allow-downgrade`);
      }
      for (const dropped of plan?.droppedColumns ?? []) {
        reasons.push(`the column ${dropped.table}.${dropped.column} is not in this build: the previous build may read it`);
      }
      return {
        event: PREFLIGHT_EVENT,
        database: store.database,
        stored_version: stored,
        build_version: SCHEMA_VERSION,
        added_tables: plan?.addedTables ?? [],
        added_columns: plan?.addedColumns ?? [],
        dropped_columns: plan?.droppedColumns ?? [],
        downgrade_refused: refused,
        old_build_tolerates: reasons.length === 0,
        reasons,
      };
    } finally {
      await store.close();
    }
  } finally {
    try {
      rmSync(folder, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
    } catch {
      // Windows holds a closed database file a moment: the folder is a temp one, left for the OS
    }
  }
}
