import { afterEach, expect, test } from "bun:test";
import { AiCallerSchema } from "@agent-harness/core";
import { OwnerOnly } from "@agent-harness/sessions/Access";
import { SelfEditJobsService } from "@agent-harness/sessions/services";
import { createStoredBus } from "@agent-harness/storage";
import { observeSelfEditJobs, type SelfEditObservation } from "../../scripts/selfedit/Observe";
import { seedSession } from "../db/support";
import { openTestStore, until } from "../event-bus/StoreSupport";

const cleanup: (() => Promise<void>)[] = [];
afterEach(async () => { for (const close of cleanup.splice(0).reverse()) await close(); });
async function fixture() {
  const store = await openTestStore();
  const reader = await store.another();
  const writer = await store.storage.unitOfWork();
  const session = (await seedSession(writer)).session;
  const foreign = (await seedSession(writer, { tenant: "foreign" })).session;
  await writer.commit();
  const ann = AiCallerSchema.parse({ id: "ann" });
  const service = new SelfEditJobsService({ tenant: "default", uow: writer, access: new OwnerOnly("default") });
  const request = (requestId: string) => ({ requestId, sessionId: session.id,
    target: { repoIdentity: "private-repo", baseCheckout: "/private/base", baseRef: "refs/heads/main", capturedBaseSha: "a".repeat(40), deploymentId: "deployment", deployedBuildId: "old" },
    authorization: { worktree: true as const, envCopy: true, localMerge: true, restart: true, executionMode: "trusted_same_user" as const,
      commands: [{ purpose: "gate" as const, argv: ["bun", "test"], timeoutMs: 10000 }] }, deadline: "2099-01-01T00:00:00.000Z" });
  const bus = await createStoredBus(reader, { pollMs: 25 });
  let observer: SelfEditObservation | undefined;
  cleanup.push(async () => { await observer?.close(); await bus.close(); await writer.rollback(); await store.close(); });
  const changed: string[] = [], failures: unknown[] = [];
  const start = async () => observer = await observeSelfEditJobs({ bus, tenant: "default", deploymentId: "deployment", unitOfWork: () => reader.unitOfWork(),
    changed: job => { changed.push(job.jobId); }, failed: error => { failures.push(error); } });
  return { store, writer, reader, session, foreign, service, ann, request, start, changed, failures };
}
test("startup snapshot and keyset scan contain only the authorized deployment tenant", async () => {
  const f = await fixture(); const job = await f.service.create(f.ann, f.request("existing"));
  const foreign = new SelfEditJobsService({ tenant: "foreign", uow: f.writer, access: new OwnerOnly("foreign") });
  await foreign.create(f.ann, { ...f.request("foreign"), sessionId: f.foreign.id }); await f.writer.commit();
  await f.start();
  expect(f.changed).toEqual([job.jobId]);
  const first = await f.writer.selfEditJobs.page("default", null, 1);
  expect(first.map(row => row.jobId)).toEqual([job.jobId]);
  expect(await f.writer.selfEditJobs.page("default", job.jobId, 1)).toEqual([]);
  await f.writer.commit();
});
test("committed cancellation invalidates the child while rollback and disposal stay silent", async () => {
  const f = await fixture(); const job = await f.service.create(f.ann, f.request("watched")); await f.writer.commit();
  const observation = await f.start(); let invalidations = 0;
  const dispose = observation.watch(job.jobId, () => { invalidations++; });
  await f.service.cancel(f.ann, { jobId: job.jobId, commandId: "rolled-back", expectedRevision: job.revision });
  await f.writer.rollback(); await Bun.sleep(75);
  expect(invalidations).toBe(0);
  await f.service.cancel(f.ann, { jobId: job.jobId, commandId: "committed", expectedRevision: job.revision });
  await f.writer.commit();
  await until(() => invalidations > 0);
  expect(f.changed).toEqual([job.jobId]);
  dispose(); const previous = invalidations;
  await observation.close();
  expect(invalidations).toBe(previous);
  expect(f.failures).toEqual([]);
});
test("a request committed after subscription starts reaches the existing effect owner", async () => {
  const f = await fixture(); await f.start();
  const job = await f.service.create(f.ann, f.request("new")); await f.writer.commit();
  await until(() => f.changed.includes(job.jobId));
  expect(f.changed).toEqual([job.jobId]);
});
