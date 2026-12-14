/** Unpacked trusted-runtime fixture: leave an acknowledged SQLite WAL after forced process exit. */
import { Database } from "bun:sqlite";
import { isAbsolute } from "node:path";
const path = process.argv[2]!;
if (!isAbsolute(path)) throw new Error("fixture_database_refused");
const db = new Database(path);
db.exec("PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL; PRAGMA wal_autocheckpoint=0; CREATE TABLE events(seq INTEGER PRIMARY KEY,id TEXT,data TEXT); CREATE TABLE schema_version(version INTEGER); INSERT INTO schema_version VALUES(1)");
db.transaction(() => db.exec("INSERT INTO events VALUES(1,'final-ack','acknowledged-in-WAL')"))();
console.log(JSON.stringify({ eventSeq: 1, eventId: "final-ack", schemaVersion: 1 }));
setInterval(() => undefined, 1000);
