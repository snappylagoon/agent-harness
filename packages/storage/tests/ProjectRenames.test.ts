import { afterEach, describe, expect, spyOn, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { AiCallerKind, AiErrorCode, ProjectRole, type AiCaller } from "@agent-harness/core";
import { ManualClock } from "@agent-harness/core/Clock";
import { newProject, newProjectPerson, TransactionOwnership, type ISessionUnitOfWork } from "@agent-harness/sessions";
import { ProjectService, ProjectTeam } from "@agent-harness/sessions/services";
import { EventType } from "@agent-harness/event-bus";
import { openStorage, type IStorage } from "../src/Storage";
import { onEventsCommitted } from "../src/EventWake";
import { lazyUnit } from "../src/LazyUnit";
import { borrowTurnUnit } from "@agent-harness/sessions/RepositoryRuntime";
import { ProjectRenameReceiptEntity } from "../src/orm/mikro/EntitiesProjects";
import { MikroEventLog } from "../src/orm/mikro/repositories/EventLog";
import { PROJECT_RENAME_RETRY_MS } from "../src/orm/mikro/repositories/ProjectRenames";
import { runDetached, type MikroUnit } from "../src/orm/mikro/Unit";

const temporaryDirectories: string[] = [];
afterEach(async () => {
  for (const directory of temporaryDirectories.splice(0)) {
    for (let attempt = 0; ; attempt += 1) {
      Bun.gc(true);
      try { rmSync(directory, { recursive: true, force: true }); break; }
      catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "EBUSY" || attempt >= 5) throw error;
        await Bun.sleep(25);
      }
    }
  }
});

const caller = (id: string): AiCaller => ({ id, kind: AiCallerKind.User, name: null });
const owner = caller("owner"), editor = caller("editor"), viewer = caller("viewer");
const unitOf = (uow: ISessionUnitOfWork) => (uow as unknown as { unit: MikroUnit }).unit;
const service = (uow: ISessionUnitOfWork, tenant = "tenant-a") => new ProjectService({
  uow, tenant, base: "/unused-project-base", access: new ProjectTeam(tenant),
});
type World = { storage: IStorage; uow: ISessionUnitOfWork; clock: ManualClock; url: string;
  project: ReturnType<typeof newProject>; input: { operationId: string; expectedUpdatedAt: Date; name: string } };

for (const driver of ["libsql", "sqlite"]) describe(`${driver} transactional project rename`, () => {
  const scenario = async (work: (world: World) => Promise<void>) => {
    const directory = mkdtempSync(join(tmpdir(), "project-rename-"));
    temporaryDirectories.push(directory);
    const url = `${driver}:${join(directory, "test.db").replaceAll("\\", "/")}`;
    const clock = new ManualClock(new Date("2026-12-30T00:00:00Z"));
    let storage: IStorage | undefined;
    let uow: ISessionUnitOfWork | undefined;
    try {
      storage = await openStorage(url, { clock });
      await storage.createSchema();
      uow = await storage.unitOfWork();
      const project = newProject({ tenant: "tenant-a", ownerId: owner.id, name: "Before", slug: "before",
        rootPath: "/unused-project-base/before", createdAt: clock.now(), updatedAt: clock.now() });
      await uow.projects.create(project);
      await uow.projectPeople.add(newProjectPerson({ projectId: project.id, person: editor.id, role: ProjectRole.Editor }));
      await uow.projectPeople.add(newProjectPerson({ projectId: project.id, person: viewer.id, role: ProjectRole.Viewer }));
      await uow.commit();
      await work({ storage, uow, clock, url, project, input: { operationId: "rename-1", expectedUpdatedAt: project.updatedAt, name: "After" } });
    } finally {
      await uow?.rollback();
      await storage?.close();
    }
  };

  test("receipt survives a new unit; matching retries append and wake once", async () => scenario(async ({ storage, uow, project, input }) => {
    let wakes = 0;
    const stop = onEventsCommitted(() => { wakes++; });
    try {
      const receipt = await service(uow).rename(editor, project.id, input);
      expect(wakes).toBe(0);
      await uow.commit();
      expect(wakes).toBe(1);
      await using retry = await storage.unitOfWork();
      expect(await service(retry).rename(editor, project.id, input)).toEqual(receipt);
      expect(await unitOf(retry).count(ProjectRenameReceiptEntity, { projectId: project.id })).toBe(1);
      const events = await new MikroEventLog(unitOf(retry)).read(0, 100, [EventType.ProjectUpdated]);
      expect(events.map(event => event.id)).toEqual([receipt.eventId]);
      expect(events[0]?.data).toEqual({ project_id: project.id, tenant: project.tenant,
        owner_id: project.ownerId, updated_at: receipt.updatedAt.toISOString() });
      const privateReceipt = await unitOf(retry).one(ProjectRenameReceiptEntity,
        { tenant: project.tenant, projectId: project.id, operationId: input.operationId });
      expect(privateReceipt).toMatchObject({ actorId: editor.id, actorKind: AiCallerKind.User, operationId: input.operationId });
      await expect(service(retry).rename(viewer, project.id, input)).rejects.toMatchObject({ code: AiErrorCode.ProjectForbidden });
      expect(events[0]?.data).not.toHaveProperty("operation_id");
      expect(JSON.stringify(events[0]?.data)).not.toContain(input.operationId);
      await retry.commit();
      expect(wakes).toBe(1);
    } finally { stop(); }
  }));

  test("fresh viewer writes and cross-tenant IDs fail before receipts", async () => scenario(async ({ uow, project, input }) => {
    await expect(service(uow).rename(viewer, project.id, input)).rejects.toMatchObject({ code: AiErrorCode.ProjectForbidden });
    await expect(service(uow, "tenant-b").rename(owner, project.id, input)).rejects.toMatchObject({ code: AiErrorCode.ProjectNotFound });
    expect(await unitOf(uow).count(ProjectRenameReceiptEntity, {})).toBe(0);
    expect((await uow.projects.get(project.tenant, project.id))?.name).toBe("Before");
  }));

  test("command mismatch and stale revisions cannot append a second receipt", async () => scenario(async ({ uow, project, input }) => {
    const receipt = await service(uow).rename(owner, project.id, input);
    await uow.commit();
    await expect(service(uow).rename(owner, project.id, { ...input, name: "Changed payload" })).rejects.toMatchObject({ code: AiErrorCode.ProjectConflict });
    await expect(service(uow).rename(owner, project.id, { ...input, operationId: "stale" })).rejects.toMatchObject({
      code: AiErrorCode.ProjectConflict, detail: { latestUpdatedAt: receipt.updatedAt.toISOString() },
    });
    expect(await unitOf(uow).count(ProjectRenameReceiptEntity, {})).toBe(1);
  }));

  test("revocation is checked again on receipt recovery", async () => scenario(async ({ uow, project, input }) => {
    await service(uow).rename(editor, project.id, input);
    await uow.commit();
    await service(uow).removePerson(owner, project.id, editor.id);
    await uow.commit();
    await expect(service(uow).rename(editor, project.id, input)).rejects.toMatchObject({ code: AiErrorCode.ProjectNotFound });
  }));

  for (const extraMs of [0, 1]) test(`retry at exactly seven days plus ${extraMs}ms preserves the documented boundary`, async () => scenario(async ({ uow, clock, project, input }) => {
    const issuedAt = clock.now().getTime();
    const receipt = await service(uow).rename(owner, project.id, input);
    await uow.commit();
    clock.advance(PROJECT_RENAME_RETRY_MS / 1_000);
    clock.advance(extraMs / 1_000);
    expect(clock.now().getTime() - issuedAt).toBe(PROJECT_RENAME_RETRY_MS + extraMs);
    if (extraMs === 0) expect(await service(uow).rename(owner, project.id, input)).toEqual(receipt);
    else await expect(service(uow).rename(owner, project.id, input)).rejects.toMatchObject({ code: AiErrorCode.ProjectConflict });
    expect(await unitOf(uow).count(ProjectRenameReceiptEntity, {})).toBe(1);
    expect((await new MikroEventLog(unitOf(uow)).read(0, 100, [EventType.ProjectUpdated])).map(event => event.id)).toEqual([receipt.eventId]);
  }));

  for (const stage of ["receipt", "event"] as const) test(`caught ${stage} failure rolls back the command savepoint`, async () => scenario(async ({ uow, project, input }) => {
    const unit = unitOf(uow);
    const fault = stage === "receipt" ? spyOn(unit, "insert").mockRejectedValue(Error("receipt fault"))
      : spyOn(MikroEventLog.prototype, "append").mockRejectedValue(Error("event fault"));
    let wakes = 0;
    const stop = onEventsCommitted(() => { wakes++; });
    try {
      await expect(service(uow).rename(owner, project.id, input)).rejects.toThrow(`${stage} fault`);
      fault.mockRestore();
      // Even if a caller catches the command error then commits unrelated work,
      // the rename, receipt, event and wake must all remain absent.
      await uow.commit();
      expect((await uow.projects.get(project.tenant, project.id))?.name).toBe("Before");
      expect(await unit.count(ProjectRenameReceiptEntity, {})).toBe(0);
      expect(await new MikroEventLog(unit).read(0, 100, [EventType.ProjectUpdated])).toEqual([]);
      expect(wakes).toBe(0);
    } finally { fault.mockRestore(); stop(); }
  }));

  test("unit rollback exposes no receipt, change or wake", async () => scenario(async ({ uow, project, input }) => {
    let wakes = 0;
    const stop = onEventsCommitted(() => { wakes++; });
    try {
      await service(uow).rename(owner, project.id, input);
      await uow.rollback();
      expect((await uow.projects.get(project.tenant, project.id))?.name).toBe("Before");
      expect(await unitOf(uow).count(ProjectRenameReceiptEntity, {})).toBe(0);
      expect(await new MikroEventLog(unitOf(uow)).read(0, 100, [EventType.ProjectUpdated])).toEqual([]);
      expect(wakes).toBe(0);
    } finally { stop(); }
  }));

  for (const duplicate of [true, false]) test(`${duplicate ? "duplicate retries" : "CAS competitors"} serialize on the project`, async () => scenario(async ({ storage, uow, project, input }) => {
    const attempt = (index: number) => runDetached(async () => {
      await using writer = await storage.unitOfWork();
      const receipt = await service(writer).rename(editor, project.id, duplicate ? input : {
        ...input, operationId: `competitor-${index}`, name: `Name ${index}`,
      });
      await writer.commit();
      return receipt;
    });
    const results = await Promise.allSettled([attempt(1), attempt(2)]);
    if (duplicate) {
      expect(results[0]?.status).toBe("fulfilled");
      expect(results[1]).toEqual(results[0]);
    } else {
      expect(results.filter(result => result.status === "fulfilled")).toHaveLength(1);
      const rejected = results.find(result => result.status === "rejected");
      expect(rejected?.status === "rejected" && rejected.reason.code).toBe(AiErrorCode.ProjectConflict);
    }
    expect(await unitOf(uow).count(ProjectRenameReceiptEntity, {})).toBe(1);
  }));

  test("caller kind binds otherwise identical operation IDs", async () => scenario(async ({ uow, project, input }) => {
    const first = await service(uow).rename(owner, project.id, input);
    const second = await service(uow).rename({ ...owner, kind: AiCallerKind.Service }, project.id, {
      ...input, name: "Service rename", expectedUpdatedAt: first.updatedAt,
    });
    expect(second.eventId).not.toBe(first.eventId);
    expect(await unitOf(uow).count(ProjectRenameReceiptEntity, {})).toBe(2);
    expect(await service(uow).rename(owner, project.id, input)).toEqual(first);
    expect((await uow.projects.get(project.tenant, project.id))?.name).toBe("Service rename");
  }));

  test("the same operation key in another project creates its own receipt", async () => scenario(async ({ uow, clock, project, input }) => {
    const other = newProject({ tenant: project.tenant, ownerId: owner.id, name: "Other", slug: "other",
      rootPath: "/unused-project-base/other", createdAt: clock.now(), updatedAt: clock.now() });
    await uow.projects.create(other);
    const first = await service(uow).rename(owner, project.id, input);
    const second = await service(uow).rename(owner, other.id, input);
    expect(first.projectId).not.toBe(second.projectId);
    expect(await unitOf(uow).count(ProjectRenameReceiptEntity, {})).toBe(2);
  }));

  for (const [label, patch] of [
    ["empty name", { name: "" }], ["large name", { name: "x".repeat(201) }],
    ["empty operation", { operationId: "" }], ["invalid revision", { expectedUpdatedAt: new Date(NaN) }],
  ] as const) test(`refuses ${label} before any receipt write`, async () => scenario(async ({ uow, project, input }) => {
    await expect(service(uow).rename(owner, project.id, { ...input, ...patch })).rejects.toMatchObject({ code: AiErrorCode.InvalidInput });
    expect(await unitOf(uow).count(ProjectRenameReceiptEntity, {})).toBe(0);
  }));

  test("borrowed commands use capability metadata without accessing settlement hooks", async () => scenario(async ({ uow, project, input }) => {
    const borrowed = borrowTurnUnit(uow, () => {});
    let wakes = 0;
    const stop = onEventsCommitted(() => { wakes++; });
    try {
      expect(await borrowed.unit.transactionCapabilities?.()).toEqual({ ownership: TransactionOwnership.Borrowed, afterCommit: true });
      expect(() => borrowed.unit.afterCommit).toThrow("cannot settle");
      const receipt = await service(borrowed.unit).rename(editor, project.id, input);
      expect(wakes).toBe(0);
      await uow.commit();
      expect(wakes).toBe(1);
      expect((await new MikroEventLog(unitOf(uow)).read(0, 100, [EventType.ProjectUpdated]))[0]?.id).toBe(receipt.eventId);
    } finally { stop(); borrowed.revoke(); }
  }));

  test("an unopened lazy unit forwards transaction capabilities", async () => scenario(async ({ uow, project, input }) => {
    const lazy = lazyUnit(Promise.resolve(uow));
    expect((await service(lazy).rename(owner, project.id, input)).name).toBe("After");
  }));

  test("project deletion removes receipts atomically while preserving durable change events", async () => scenario(async ({ uow, project, input }) => {
    const receipt = await service(uow).rename(owner, project.id, input);
    await uow.commit();
    await uow.projects.remove(project.tenant, project.id);
    expect(await unitOf(uow).count(ProjectRenameReceiptEntity, { tenant: project.tenant, projectId: project.id })).toBe(0);
    await uow.rollback();
    expect(await unitOf(uow).count(ProjectRenameReceiptEntity, { projectId: project.id })).toBe(1);
    await uow.projects.remove(project.tenant, project.id);
    await uow.commit();
    expect(await unitOf(uow).count(ProjectRenameReceiptEntity, { projectId: project.id })).toBe(0);
    expect(await new MikroEventLog(unitOf(uow)).get(receipt.eventId)).not.toBeNull();
    await expect(service(uow).rename(owner, project.id, input)).rejects.toMatchObject({ code: AiErrorCode.ProjectNotFound });
  }));

  test("later activity retains original receipts without changing existing key expiry behavior", async () => scenario(async ({ uow, clock, project, input }) => {
    const first = await service(uow).rename(owner, project.id, input);
    await uow.commit();
    const key = { tenant: project.tenant, projectId: project.id, operationId: input.operationId };
    const original = await unitOf(uow).one(ProjectRenameReceiptEntity, key);
    expect(original).not.toBeNull();
    clock.advance(PROJECT_RENAME_RETRY_MS / 1_000 + 1);
    await service(uow).rename(owner, project.id, { ...input, operationId: "fresh-after-expiry", expectedUpdatedAt: first.updatedAt, name: "New name" });
    await uow.commit();
    expect(await unitOf(uow).one(ProjectRenameReceiptEntity, key)).toEqual(original);
    await expect(service(uow).rename(owner, project.id, input)).rejects.toMatchObject({ code: AiErrorCode.ProjectConflict });
    expect(await new MikroEventLog(unitOf(uow)).get(first.eventId)).not.toBeNull();
  }));

  test("failed publication preserves the original receipt and durable prior event", async () => scenario(async ({ uow, project, input }) => {
    const first = await service(uow).rename(owner, project.id, input);
    await uow.commit();
    const fault = spyOn(MikroEventLog.prototype, "append").mockRejectedValue(Error("publication fault"));
    try {
      await expect(service(uow).rename(owner, project.id, {
        ...input, operationId: "failed-later-publication", expectedUpdatedAt: first.updatedAt, name: "Never committed",
      })).rejects.toThrow("publication fault");
    } finally { fault.mockRestore(); }
    await uow.commit();
    const prior = await unitOf(uow).one<{ name: string; fingerprint: string }>(ProjectRenameReceiptEntity,
      { tenant: project.tenant, projectId: project.id, operationId: input.operationId });
    expect(prior?.name).toBe(first.name);
    expect(prior?.fingerprint).not.toBe("");
    expect(await unitOf(uow).count(ProjectRenameReceiptEntity, { projectId: project.id })).toBe(1);
    expect(await new MikroEventLog(unitOf(uow)).get(first.eventId)).not.toBeNull();
  }));

  test("incomplete units fail closed before project lookup", async () => scenario(async ({ uow, project, input }) => {
    const incomplete = {
      projects: uow.projects,
      transactionCapabilities: () => ({ ownership: TransactionOwnership.Owned, afterCommit: false }),
      get afterCommit() { throw Error("unsupported hook getter must not be accessed"); },
    } as unknown as ISessionUnitOfWork;
    await expect(service(incomplete).rename(owner, project.id, input)).rejects.toMatchObject({ code: AiErrorCode.ProjectConflict });
    expect(await unitOf(uow).count(ProjectRenameReceiptEntity, {})).toBe(0);
  }));
});
