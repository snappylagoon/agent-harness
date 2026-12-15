import { MULTI_PROCESS, openStorage } from "@agent-harness/storage/Storage";
import { createStoredBus } from "../../packages/storage/src/StoredBus";

// Another process publishing to a store: opens the file, publishes `n` events through its own StoredBus, prints JSON.
//   bun tests/event-bus/ProcessPublisher.ts <url> <n> [schema]   (the schema of a PostgreSQL store)
const [url = "", count = "3", schema = ""] = process.argv.slice(2);
const storage = await openStorage(url, { ...MULTI_PROCESS, ...(schema === "" ? {} : { schema }) });
const bus = await createStoredBus(storage);
for (let i = 1; i <= Number(count); i += 1) {
  await bus.publish({ type: "proc.n", source: "child", subject: String(i), data: {} });
}
await bus.close();
await storage.close();
console.log(JSON.stringify({ published: Number(count), doneAt: Date.now() }));
