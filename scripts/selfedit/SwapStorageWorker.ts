/** Bounded by its owning subprocess runner; stdout contains metadata only. Never run on an unowned database. */
import { Database } from "bun:sqlite";
import { closeSync, existsSync, fsyncSync, openSync, readFileSync, statSync } from "node:fs";
import { assertSwapFile, placeSwapArtifact, swapDigest } from "./SwapFiles";

import type { SnapshotProof, StorageWitness } from "../../apps/agent-harness-api/src/PreflightContract";
export type { SnapshotProof, StorageWitness } from "../../apps/agent-harness-api/src/PreflightContract";

function witness(db: Database): StorageWitness {
  if ((db.query("PRAGMA integrity_check").get() as { integrity_check: string }).integrity_check !== "ok") throw new Error("integrity_failed");
  const event = db.query("SELECT seq, id FROM events ORDER BY seq DESC LIMIT 1").get() as { seq: number; id: string } | null;
  const schema = db.query("SELECT MAX(version) AS version FROM schema_version").get() as { version: number | null };
  if (!event || !Number.isSafeInteger(event.seq) || typeof event.id !== "string" || !Number.isSafeInteger(schema.version)) throw new Error("witness_unavailable");
  return { eventSeq: event.seq, eventId: event.id, schemaVersion: schema.version! };
}
export function inspectSqlite(path: string, expected?: StorageWitness | null): SnapshotProof {
  const db = new Database(path, { readonly: true });
  try {
    db.exec("PRAGMA busy_timeout=1000");
    if (expected) {
      const acknowledged = db.query("SELECT id FROM events WHERE seq = ?").get(expected.eventSeq) as { id: string } | null;
      if (acknowledged?.id !== expected.eventId) throw new Error("acknowledged_write_missing");
    }
    return { ...witness(db), digest: swapDigest(path), bytes: statSync(path).size };
  } finally { db.close(); }
}
export function snapshotSqlite(source: string, destination: string, expected: StorageWitness): SnapshotProof {
  if (existsSync(destination)) throw new Error("snapshot_destination_exists");
  const db = new Database(source, { readonly: true });
  try {
    db.exec("PRAGMA busy_timeout=1000");
    db.exec("BEGIN");
    const observed = witness(db);
    const acknowledged = db.query("SELECT id FROM events WHERE seq = ?").get(expected.eventSeq) as { id: string } | null;
    if (observed.eventSeq < expected.eventSeq || acknowledged?.id !== expected.eventId || observed.schemaVersion !== expected.schemaVersion) throw new Error("acknowledged_write_mismatch");
    db.exec("COMMIT");
    // SQLite itself reads a consistent image, including a committed WAL; never copy live DB/WAL independently.
    db.query("VACUUM INTO ?").run(destination);
  } finally { db.close(); }
  const proof = inspectSqlite(destination, expected);
  if (proof.eventSeq < expected.eventSeq || proof.schemaVersion !== expected.schemaVersion) throw new Error("snapshot_witness_mismatch");
  const fd = openSync(destination, "r+");
  try { fsyncSync(fd); } finally { closeSync(fd); }
  return proof;
}
if (import.meta.main) {
  try {
    const args = process.argv.slice(2);
    if (args.length !== 2 || args[0] !== "--request-file") throw new Error("storage_request_refused");
    assertSwapFile(args[1]!);
    if (statSync(args[1]!).size > 65536) throw new Error("storage_request_refused");
    const input = JSON.parse(readFileSync(args[1]!, "utf8")) as { operation: "snapshot" | "inspect" | "place"; source: string; destination?: string; expected?: StorageWitness; expectedDigest?: string };
    if (input.operation === "place") { placeSwapArtifact(input.source, input.destination!, input.expectedDigest!); console.log("{}"); process.exit(0); }
    const result = input.operation === "snapshot" ? snapshotSqlite(input.source, input.destination!, input.expected!) : inspectSqlite(input.source, input.expected);
    console.log(JSON.stringify(result));
  } catch { process.stderr.write("swap_storage_refused\n"); process.exitCode = 1; }
}
