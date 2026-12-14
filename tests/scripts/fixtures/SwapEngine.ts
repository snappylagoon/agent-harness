/** Compiled disposable SQLite/HTTP engine. The constant is synthetic, never an actual account credential. */
import { Database } from "bun:sqlite";
import { DeploymentAdmission } from "@agent-harness/api/DeploymentAdmission";
import { PREFLIGHT_EVENT } from "@agent-harness/api/PreflightContract";
import { SYNTHETIC_SWAP_TOKEN } from "./SwapFixtureContract";
import type { DeploymentContinuity } from "@agent-harness/api/DeploymentAdmission";
import { writeFileSync } from "node:fs";
import { dirname, isAbsolute, join } from "node:path";
const argv = process.argv.slice(2);
const value = (name: string) => { const at = argv.indexOf(name); if (at < 0 || !argv[at + 1]) throw new Error("fixture_argument_missing"); return argv[at + 1]!; };
const buildId = value("--build-id");
if (argv.includes("--check")) {
  const db = new Database(value("--check-database"), { readonly: true });
  const stored = (db.query("SELECT MAX(version) AS version FROM schema_version").get() as { version: number }).version; db.close();
  console.log(JSON.stringify({ event: PREFLIGHT_EVENT, database: "sqlite", stored_version: stored, build_version: 1, added_tables: [], added_columns: [], dropped_columns: [], downgrade_refused: stored > 1, old_build_tolerates: stored === 1, reasons: [] }));
  process.exit(stored === 1 ? 0 : 3);
}
const database = value("--database");
if (!isAbsolute(database)) throw new Error("fixture_database_not_absolute");
writeFileSync(join(dirname(database), "fixture-boot.json"), JSON.stringify({ argv }));
const db = new Database(database);
db.exec("PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL; CREATE TABLE IF NOT EXISTS fixture_runtime(build TEXT); DELETE FROM fixture_runtime");
db.query("INSERT INTO fixture_runtime VALUES(?)").run(buildId);
writeFileSync(join(dirname(database), "fixture-boot.json"), JSON.stringify({ argv, step: "database_ready" }));
const receipt = argv.includes("--receipt") ? value("--receipt") : null;
const admission = new DeploymentAdmission(receipt, receipt === null ? null : 1);
const server = (() => { try { return Bun.serve({ hostname: "127.0.0.1", port: Number(value("--port")), fetch: async (request) => {
  const path = new URL(request.url).pathname;
  if (request.headers.get("authorization") !== `Bearer ${SYNTHETIC_SWAP_TOKEN}`) return Response.json({ ok: false }, { status: 401 });
  if (path === "/healthz") return Response.json({ ok: true, data: { status: "ok", build_id: buildId } });
  if (path === "/api/v1/harness/meta") return Response.json({ ok: true, data: { build_id: buildId } });
  if (path === "/control/freeze") {
    admission.freeze();
    const event = db.query("SELECT seq,id FROM events ORDER BY seq DESC LIMIT 1").get() as { seq: number; id: string };
    return Response.json({ eventSeq: event.seq, eventId: event.id, schemaVersion: 1 });
  }
  if (path === "/control/release") { await admission.release(receipt!, async () => undefined); return Response.json({ released: true }); }
  if (path === "/control/probe") {
    const row = db.query("SELECT MAX(seq) AS seq FROM events").get() as { seq: number };
    return Response.json(admission.recordContinuity(receipt!, { generation: 1, sessionId: "fixture-session", cursor: row.seq }));
  }
  if (path === "/control/ack") return Response.json(admission.acknowledge(receipt!, await request.json() as DeploymentContinuity));
  if (path === "/control/internal-write") { db.exec("INSERT INTO events VALUES(3,'probation-internal','discardable')"); return Response.json({ written: true }); }
  if (path === "/write") {
    if (!admission.permits("fixture.write")) return Response.json({ refused: true }, { status: 503 });
    const seq = (db.query("SELECT MAX(seq)+1 AS seq FROM events").get() as { seq: number }).seq;
    db.transaction(() => db.query("INSERT INTO events VALUES(?,?,?)").run(seq, `ack-${seq}`, "last-acknowledged-value"))();
    return Response.json({ eventSeq: seq, eventId: `ack-${seq}`, schemaVersion: 1 });
  }
  if (path === "/read") return Response.json(db.query("SELECT seq,id,data FROM events ORDER BY seq").all());
  return Response.json({ refused: true }, { status: 404 });
} }); } catch (error) { writeFileSync(join(dirname(database), "fixture-boot.json"), JSON.stringify({ step: "listen_failed", error: error instanceof Error ? error.message : "fixture_error" })); throw error; } })();
writeFileSync(join(dirname(database), "fixture-boot.json"), JSON.stringify({ argv, step: "listening", port: server.port, buildId, unrelatedEnvironmentAbsent: process.env["SELF_EDIT_UNRELATED_CANARY"] === undefined }));
let stopping: Promise<void> | null = null;
const stop = () => stopping ??= (async () => { await server.stop(true); db.close(); process.exit(0); })();
process.stdin.on("end", () => void stop());
process.stdin.on("close", () => void stop());
process.stdin.resume();
