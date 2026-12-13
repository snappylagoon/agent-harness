import { DEFERRED, MULTI_PROCESS, openStorage } from "@agent-harness/storage/Storage";
import { arriveAtBarrier, syncRound } from "./Barrier";
import { newSessionType } from "@agent-harness/sessions/records/index";

// One process of a multi-process run on one SQLite-family file, through any database: `n` transactions that read, wait (so
// another process can commit in between, as one does during a swap), then write. Prints what happened as JSON.
//   bun tests/db/MultiProcessWorker.ts <url> <deferred|immediate|default> <n> <who> [schema]
const [url = "", mode = "deferred", rounds = "50", who = "w", schema = ""] = process.argv.slice(2);
const preset = mode === "immediate" ? MULTI_PROCESS : mode === "default" ? {} : DEFERRED;
const storage = await openStorage(url, { ...preset, ...(schema === "" ? {} : { schema }) });
const uow = await storage.unitOfWork();
await arriveAtBarrier(who);

const committed: string[] = [];
const errors: Record<string, number> = {};

/** The SQLite code of a driver error, wherever the ORM put it: on the error, or down its cause chain. */
function codeOf(error: unknown): string {
  for (let current = error; current instanceof Error; current = current.cause) {
    const code = (current as { code?: unknown }).code;
    if (typeof code === "string" && code.startsWith("SQLITE")) {
      return code;
    }
    const named = /SQLITE_[A-Z_]+/.exec(current.message)?.[0];
    if (named !== undefined) {
      return named;
    }
  }
  return error instanceof Error ? error.message : String(error);
}

for (let round = 0; round < Number(rounds); round += 1) {
  const code = `${who}-${round}`;
  try {
    try {
      await uow.sessionTypes.get("read-first");
    } finally {
      await syncRound(who, round); // deferred runs: both hold a read before either writes
    }
    await Bun.sleep(Math.random() * 4);
    await uow.sessionTypes.add(newSessionType({ code, name: code }));
    await uow.commit();
    committed.push(code);
  } catch (error) {
    await uow.rollback();
    const failure = codeOf(error);
    errors[failure] = (errors[failure] ?? 0) + 1;
  }
}
await storage.close();
console.log(JSON.stringify({ who, committed, errors }));
