import { newSessionApprovalAsk } from "@agent-harness/sessions";
import { MULTI_PROCESS, openStorage } from "@agent-harness/storage/Storage";
import { seedSession } from "../db/support";

const [url = ""] = process.argv.slice(2);
const storage = await openStorage(url, MULTI_PROCESS);

const unit = async (body: (uow: Awaited<ReturnType<typeof storage.unitOfWork>>) => Promise<void>): Promise<void> => {
  const uow = await storage.unitOfWork();
  await body(uow);
  await uow.commit();
};

let kept = "";
let gone = "";
await unit(async (uow) => {
  kept = (await seedSession(uow)).session.id;
});
await unit(async (uow) => {
  const session = await uow.sessions.get(kept);
  if (session !== null) {
    await uow.sessions.save({ ...session, title: "renamed" });
  }
});
await unit(async (uow) => {
  await uow.approvalAsks.add(
    newSessionApprovalAsk({ askId: "k1", rootSessionId: kept, raisedSessionId: kept, raisedTurnId: "t1", path: [kept], tool: "bash", createdAt: new Date() }),
  );
});
await unit(async (uow) => {
  gone = (await seedSession(uow)).session.id;
});
await unit(async (uow) => {
  await uow.sessions.delete(gone);
});
await storage.close();
console.log(JSON.stringify({ kept, gone, doneAt: Date.now() }));
