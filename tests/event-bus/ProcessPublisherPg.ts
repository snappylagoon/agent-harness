import { MULTI_PROCESS, openStorage } from "@agent-harness/storage/Storage";
import { createStoredBus } from "../../packages/storage/src/StoredBus";

// Another process publishing one event to a PostgreSQL store (its own connection, so it is another process to the database):
//   bun tests/event-bus/ProcessPublisherPg.ts <url> <schema> [subject]
// Prints JSON with the time the publish returned.
const [url = "", schema = "", subject = "1"] = process.argv.slice(2);
const storage = await openStorage(url, { ...MULTI_PROCESS, poolSize: 2, schema });
const bus = await createStoredBus(storage);
await bus.publish({ type: "proc.n", source: "child", subject, data: {} });
const doneAt = Date.now();
await bus.close();
await storage.close();
console.log(JSON.stringify({ published: 1, doneAt }));
