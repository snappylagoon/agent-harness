import { afterAll, expect, test } from "bun:test";
import { EventType, parseProjectFact } from "@agent-harness/event-bus";
import { IssueActorKind } from "@agent-harness/core";
import { newIssue, newProject, newSessionProject } from "@agent-harness/sessions";
import { createStoredBus } from "@agent-harness/storage/StoredBus";
import type { MikroSessionUnitOfWork } from "@agent-harness/storage/orm/mikro/UnitOfWork";
import { seedSession } from "../db/support";
import { inLog, openTestStore, until } from "../event-bus/StoreSupport";

const store = await openTestStore();
afterAll(() => store.close());

async function world() {
  const uow = await store.storage.unitOfWork() as unknown as MikroSessionUnitOfWork;
  const p = newProject({ tenant: "default", name: "Project", slug: crypto.randomUUID(), rootPath: "/project" });
  const q = newProject({ ...p, id: crypto.randomUUID(), slug: crypto.randomUUID() });
  await uow.projects.create(p);
  await uow.projects.create(q);
  const { session } = await seedSession(uow);
  const binding = newSessionProject({ sessionId: session.id, projectId: p.id });
  await uow.sessionProjects.bind(binding);
  const unbound = (await seedSession(uow)).session;
  await uow.commit();
  const head = await inLog(store.storage, log => log.head());
  return { uow, p, q, binding, unbound, head };
}
type World = Awaited<ReturnType<typeof world>>;
const factsAfter = (head: number) => inLog(store.storage, log => log.read(head, 100));

const changes = [
  { name: "bind", type: EventType.SessionProjectChanged, run: async ({ uow, p, unbound }: World) => {
    await uow.sessionProjects.bind(newSessionProject({ sessionId: unbound.id, projectId: p.id }));
  } },
  { name: "create", type: EventType.ProjectCreated, run: async ({ uow, p }: World) => {
    await uow.projects.create(newProject({ ...p, id: crypto.randomUUID(), slug: crypto.randomUUID() }));
  } },
  { name: "update", type: EventType.ProjectUpdated, run: async ({ uow, p }: World) => {
    expect(await uow.projects.update({ ...p, name: "Renamed", updatedAt: new Date(p.updatedAt.getTime() + 1) }, p.updatedAt)).toBe(true);
  } },
  { name: "rebind", type: EventType.SessionProjectChanged, run: async ({ uow, q, binding }: World) => {
    await uow.sessionProjects.bind({ ...binding, projectId: q.id });
  } },
  { name: "workspace change", type: EventType.SessionProjectChanged, run: async ({ uow, binding }: World) => {
    await uow.sessionProjects.bind({ ...binding, workspace: "task" });
  } },
  { name: "unbind", type: EventType.SessionProjectChanged, run: async ({ uow, binding }: World) => {
    await uow.sessionProjects.remove(binding.sessionId);
  } },
];

test.each(changes.flatMap(change => [true, false].map(commit => ({ ...change, commit }))))("$name commit=$commit publishes only committed writes once", async ({ type, run, commit }) => {
  const w = await world();
  const bus = await createStoredBus(store.storage, { pollMs: 60_000 });
  const stop = new AbortController();
  const seen: unknown[] = [];
  const consume = (async () => {
    for await (const event of bus.subscribe([type], { after: w.head, signal: stop.signal })) seen.push(event);
  })();
  try {
    await run(w);
    await Bun.sleep(20);
    expect(seen).toEqual([]);
    if (commit) {
      await w.uow.commit();
      await until(() => seen.length === 1);
      await w.uow.commit();
      const events = await factsAfter(w.head);
      expect(events).toHaveLength(1);
      expect(parseProjectFact(events[0]!.type, events[0]!.data)).not.toBeNull();
      expect(events[0]!.type).toBe(type);
      if (type === EventType.SessionProjectChanged) {
        const sessionId = events[0]!.data.session_id as string;
        const current = await w.uow.sessionProjects.get(sessionId);
        expect(events[0]!.data).toEqual({
          session_id: sessionId, project_id: current?.projectId ?? null,
          previous_project_id: sessionId === w.unbound.id ? null : w.p.id, workspace: current?.workspace ?? null,
          tenant: "default", owner_id: "ann",
        });
        await w.uow.commit();
      }
    } else {
      await w.uow.rollback();
      expect(await factsAfter(w.head)).toEqual([]);
    }
  } finally {
    await w.uow.rollback();
    stop.abort();
    await consume;
    await bus.close();
  }
});

test.each(["bind", "missing unbind", "missing delete", "stale update"])("%s makes no fact", async (action) => {
  const w = await world();
  if (action === "bind") await w.uow.sessionProjects.bind(w.binding);
  if (action === "missing unbind") await w.uow.sessionProjects.remove("absent");
  if (action === "missing delete") await w.uow.projects.remove("default", "absent");
  if (action === "stale update") expect(await w.uow.projects.update(w.p, new Date(0))).toBe(false);
  await w.uow.commit();
  expect(await factsAfter(w.head)).toEqual([]);
});

test.each([true, false])("project deletion commit=%s removes memberships/issues atomically with bounded facts", async (commit) => {
  const w = await world();
  const issue = newIssue({ tenant: "default", projectId: w.p.id, title: "Task", createdByKind: IssueActorKind.Person, createdByRef: "ann" });
  await w.uow.issues.create(issue);
  await w.uow.commit();
  await w.uow.projects.remove("default", w.p.id);
  if (commit) await w.uow.commit(); else await w.uow.rollback();
  const events = await factsAfter(w.head);
  expect(events.map(event => ({ type: event.type, data: event.data }))).toEqual(commit ? [
    { type: EventType.SessionProjectChanged, data: { session_id: w.binding.sessionId, project_id: null, previous_project_id: w.p.id, workspace: null, tenant: "default", owner_id: "ann" } },
    { type: EventType.ProjectDeleted, data: { project_id: w.p.id, tenant: "default", owner_id: w.p.ownerId } },
  ] : []);
  expect((await w.uow.projects.get("default", w.p.id)) === null).toBe(commit);
  expect((await w.uow.sessionProjects.get(w.binding.sessionId)) === null).toBe(commit);
  expect((await w.uow.issues.get("default", issue.id)) === null).toBe(commit);
  await w.uow.commit();
});
