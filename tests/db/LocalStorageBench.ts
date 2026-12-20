import { SessionTurnState } from "@agent-harness/sessions";
import type { ISessionUnitOfWork } from "@agent-harness/sessions";
import { createVisibility } from "@agent-harness/sessions/Access";
import { openStorage } from "@agent-harness/storage/Storage";

import { withLocalFile } from "./LocalFile";
import { START, seedSession, seedTurn, userMessage } from "./support";

// bun tests/db/LocalStorageBench.ts [libsql|sqlite] [iterations]
const [database = "libsql", count = "1000", workerFile] = process.argv.slice(2);
const iterations = Number(count);
if (!["libsql", "sqlite"].includes(database) || !Number.isInteger(iterations) || iterations < 1 || iterations > 10_000) {
  throw new Error("Usage: bun tests/db/LocalStorageBench.ts [libsql|sqlite] [1..10000 iterations]");
}

let step = "opening storage";
const started = performance.now();
const progress = (line: string) => console.log("[" + ((performance.now() - started) / 1000).toFixed(1) + "s] " + line);


async function measure(name: string, count: number, work: (iteration: number) => Promise<unknown>): Promise<void> {
  step = name;
  progress("starting " + name);
  const samples: number[] = [];
  for (let iteration = 0; iteration < count; iteration += 1) {
    const before = performance.now();
    await work(iteration);
    samples.push(performance.now() - before);
    if ((iteration + 1) % 500 === 0) progress(name + " " + (iteration + 1) + "/" + count);
  }
  samples.sort((a, b) => a - b);
  const mean = samples.reduce((sum, sample) => sum + sample, 0) / count;
  const p95 = samples[Math.ceil(count * 0.95) - 1] ?? 0;
  progress(name + " | n=" + count + " mean=" + mean.toFixed(3) + " ms p95=" + p95.toFixed(3) + " ms");
}

async function transaction<T>(unit: ISessionUnitOfWork, work: (unit: ISessionUnitOfWork) => Promise<T>): Promise<T> {
  await using owned = unit;
  const value = await work(owned);
  await owned.commit();
  return value;
}

async function benchmark(file: string): Promise<void> {
  const timeout = setTimeout(() => {
    console.error("STALE: " + step);
    process.exit(2);
  }, 90_000);
  try {
    progress(database + " " + iterations + " iterations");
    await using store = await openStorage(database + ":" + file);
    await store.createSchema();
    step = "seeding sessions and messages";
    const { session, turn } = await transaction(await store.unitOfWork(), async unit => {
      const first = await seedSession(unit, { title: "initial" });
      for (let index = 1; index < 100; index += 1) await seedSession(unit);
      const turn = await seedTurn(unit, first.session, first.timeline, 1, { state: SessionTurnState.FinalAnswer, endedAt: START });
      for (let sequence = 1; sequence <= 50; sequence += 1) {
        const id = "message-" + sequence;
        await unit.messages.append({ turnId: turn.id, id, sequence, message: userMessage(id, "benchmark message ".repeat(30)), createdAt: START });
      }
      return { session: first.session, turn };
    });
    progress("seeded 100 sessions and 50 messages");

    const writer = () => store.unitOfWork("bench writer");
    const reader = () => store.readOnlyUnit?.("bench reader", "autocommit") ?? writer();
    const get = (unit: ISessionUnitOfWork) => unit.sessions.get(session.id);
    const list = (unit: ISessionUnitOfWork) => unit.sessions.list({
      limit: 50, visible: createVisibility({ everything: true, tenant: session.tenant }),
    });
    const messages = (unit: ISessionUnitOfWork) => unit.messages.ofTurns([turn.id]);
    // Warm up both connections and the query shapes before collecting samples.
    for (let index = 0; index < 25; index += 1) {
      await transaction(await writer(), get);
      await transaction(await reader(), list);
      await transaction(await reader(), messages);
    }

    await measure("primary-key read (writer transaction)", iterations, async () => transaction(await writer(), get));
    await measure("primary-key read (read handle)", iterations, async () => transaction(await reader(), get));
    await measure("list 50 sessions", iterations, async () => transaction(await reader(), list));
    await measure("load 50 messages", iterations, async () => transaction(await reader(), messages));
    await measure("set title and append event", iterations, async index =>
      transaction(await writer(), unit => unit.sessions.setTitle(session.id, "iteration " + index, null)));

    // Start the readers while the write is staged, then commit on an independent timer.
    await measure("4 readers + 1 writer with a 2 ms hold", Math.min(iterations, 500), async index => {
      await using write = await writer();
      await write.sessions.setTitle(session.id, "mixed " + index, null);
      await Promise.all([
        Bun.sleep(2).then(() => write.commit()),
        ...Array.from({ length: 4 }, async () => transaction(await reader(), get)),
      ]);
    });
  } finally {
    clearTimeout(timeout);
  }
}

if (workerFile === undefined) {
  // The parent owns cleanup even if a blocked native call prevents the worker's watchdog from firing.
  await withLocalFile("agh-local-storage-bench-", async file => {
    const child = Bun.spawn([process.execPath, import.meta.path, database, count, file], { stdout: "inherit", stderr: "inherit" });
    const timer = setTimeout(() => {
      console.error("STALE: local storage benchmark worker");
      child.kill();
    }, 95_000);
    try {
      process.exitCode = await child.exited;
    } finally {
      clearTimeout(timer);
    }
  });
} else {
  await benchmark(workerFile);
}
