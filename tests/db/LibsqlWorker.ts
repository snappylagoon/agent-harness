import { DEFERRED, MULTI_PROCESS, openStorage } from "@agent-harness/storage/Storage";
import { arriveAtBarrier, syncRound } from "./Barrier";

const [url = "", mode = "deferred", rounds = "50", who = "w", turnId = ""] = process.argv.slice(2);
const options = mode === "immediate" ? MULTI_PROCESS : mode === "default" ? {} : DEFERRED;
const storage = await openStorage(url, options);
const uow = await storage.unitOfWork();
await arriveAtBarrier(who);

let committed = 0;
const errors: Record<string, number> = {};
for (let round = 0; round < Number(rounds); round += 1) {
  try {
    let last = 0;
    try {
      last = await uow.events.last(turnId);
    } finally {
      await syncRound(who, round);
    }
    await Bun.sleep(Math.random() * 4);
    await uow.events.mark(turnId, last + 1, "worker");
    await uow.commit();
    committed += 1;
  } catch (error) {
    await uow.rollback();
    let code = "unknown";
    for (let cause: unknown = error; cause instanceof Error; cause = cause.cause) {
      const found = (cause as { code?: string }).code;
      if (found !== undefined) {
        code = found;
        break;
      }
    }
    errors[code] = (errors[code] ?? 0) + 1;
  }
}
await storage.close();
console.log(JSON.stringify({ who, committed, errors }));
