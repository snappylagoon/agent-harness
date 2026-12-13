import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { openStorage } from "@agent-harness/storage/Storage";
import { newSessionType } from "@agent-harness/sessions/records/index";

// In-process contention on one file, measured. Prints one JSON line.
//   bun tests/db/ContentionBench.ts <libsql|sqlite> <default|off> <connections> <tasks per connection> <rounds>
// Every task does read, wait a few ms, write, commit (a turn, a job, an approval), `rounds` times, all tasks at once.
const [database = "libsql", mode = "default", connections = "2", tasks = "5", rounds = "10"] = process.argv.slice(2);
const options = mode === "off" ? { busyMs: 0, immediate: false } : {};
const url = `${database}:${join(mkdtempSync(join(tmpdir(), "bench-")), "b.db").replaceAll("\\", "/")}`;

const stores = [];
for (let index = 0; index < Number(connections); index += 1) {
  const storage = await openStorage(url, options);
  await storage.createSchema();
  stores.push(storage);
}

let maxGap = 0;
let last = performance.now();
const timer = setInterval(() => {
  const now = performance.now();
  maxGap = Math.max(maxGap, now - last - 10);
  last = now;
}, 10);

const errors: Record<string, number> = {};
const latencies: number[] = [];
let committed = 0;
const started = performance.now();
const work = stores.flatMap((storage, s) =>
  Array.from({ length: Number(tasks) }, async (_, t) => {
    const uow = await storage.unitOfWork();
    for (let round = 0; round < Number(rounds); round += 1) {
      const code = `c${s}-t${t}-r${round}`;
      const began = performance.now();
      try {
        await uow.sessionTypes.get("read-first");
        await Bun.sleep(Math.random() * 4);
        await uow.sessionTypes.add(newSessionType({ code, name: code }));
        await uow.commit();
        committed += 1;
        latencies.push(performance.now() - began);
      } catch (error) {
        await uow.rollback().catch(() => undefined);
        const text = error instanceof Error ? `${(error as { code?: string }).code ?? ""} ${error.message}`.slice(0, 80) : String(error);
        errors[text] = (errors[text] ?? 0) + 1;
      }
    }
  }),
);
const timeout = setTimeout(() => {
  console.log(JSON.stringify({ database, mode, connections, tasks, stalled: true, committed }));
  process.exit(2);
}, 60000);
await Promise.all(work);
clearTimeout(timeout);
clearInterval(timer);
latencies.sort((a, b) => a - b);
const attempted = Number(connections) * Number(tasks) * Number(rounds);
const rows = await (await stores[0]!.unitOfWork()).sessionTypes.get("c0-t0-r0");
void rows;
console.log(
  JSON.stringify({
    database, mode, connections: Number(connections), tasks: Number(tasks), attempted, committed, errors,
    totalMs: Math.round(performance.now() - started),
    p50: Math.round(latencies[Math.floor(latencies.length / 2)] ?? 0),
    p99: Math.round(latencies[Math.floor(latencies.length * 0.99)] ?? 0),
    maxLoopGapMs: Math.round(maxGap),
  }),
);
for (const storage of stores) {
  await storage.close();
}
process.exit(0);
