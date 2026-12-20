import { MULTI_PROCESS, openStorage } from "@agent-harness/storage/Storage";
import { createStoredBus } from "../../packages/storage/src/StoredBus";

const [url = "", schema = "", subject = "1"] = process.argv.slice(2);
const storage = await openStorage(url, { ...MULTI_PROCESS, poolSize: 2, schema });
const bus = await createStoredBus(storage);
await bus.publish({ type: "proc.n", source: "child", subject, data: {} });
const doneAt = Date.now();
await bus.close();
await storage.close();
console.log(JSON.stringify({ published: 1, doneAt }));
