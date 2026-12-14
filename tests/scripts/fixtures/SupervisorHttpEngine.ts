/** Standalone native-spawn regression: fixture root only, no account configuration or credentials. */
import { Database } from "bun:sqlite";
import { writeFileSync } from "node:fs";
import { isAbsolute, join } from "node:path";
const root = process.argv[2]!;
if (!isAbsolute(root)) throw new Error("fixture_root_refused");
const db = new Database(join(root, "http-fixture.sqlite"));
db.exec("CREATE TABLE fixture_ack(value TEXT); INSERT INTO fixture_ack VALUES('acknowledged')");
const canaryAbsent = process.env["SELF_EDIT_UNRELATED_CANARY"] === undefined;
const server = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: () => Response.json({ databaseReady: db.query("SELECT value FROM fixture_ack").get() !== null, unrelatedEnvironmentAbsent: canaryAbsent }) });
writeFileSync(join(root, "http-fixture.ready.json"), JSON.stringify({ port: server.port }));
let stopping: Promise<void> | null = null;
const stop = () => stopping ??= (async () => { await server.stop(true); db.close(); writeFileSync(join(root, "http-fixture.stopped.json"), JSON.stringify({ databaseClosed: true, serverClosed: true })); process.exit(0); })();
process.stdin.on("end", () => void stop()); process.stdin.on("close", () => void stop()); process.stdin.resume();
