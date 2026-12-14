import { afterAll, describe, expect, test } from "bun:test";
import { EventType } from "@agent-harness/event-bus";
import { ProjectRole } from "@agent-harness/core";
import { newProject, newProjectPerson, newProjectRepo } from "@agent-harness/sessions";
import type { MikroSessionUnitOfWork } from "@agent-harness/storage/orm/mikro/UnitOfWork";
import { inLog, openTestStore } from "../event-bus/StoreSupport";

const store = await openTestStore();
afterAll(() => store.close());

async function world() {
  const uow = await store.storage.unitOfWork() as unknown as MikroSessionUnitOfWork;
  const project = newProject({ tenant: "acme", name: "Project", slug: crypto.randomUUID(), rootPath: "/project" });
  await uow.projects.create(project);
  await uow.projectPeople.add(newProjectPerson({ projectId: project.id, person: "bob" }));
  await uow.commit();
  const head = await inLog(store.storage, log => log.head());
  return { uow, project, head };
}
type World = Awaited<ReturnType<typeof world>>;
const after = (head: number) => inLog(store.storage, log => log.read(head, 100));

const people = [
  { name: "add", run: ({ uow, project }: World) => uow.projectPeople.add(newProjectPerson({ projectId: project.id, person: "cy" })), person: "cy", role: ProjectRole.Viewer, change: "added" },
  { name: "change role", run: ({ uow, project }: World) => uow.projectPeople.add(newProjectPerson({ projectId: project.id, person: "bob", role: ProjectRole.Editor })), person: "bob", role: ProjectRole.Editor, change: "changed" },
  { name: "remove", run: ({ uow, project }: World) => uow.projectPeople.remove(project.id, "bob"), person: "bob", role: null, change: "removed" },
];

describe("adding a person emits project.people_changed in the same transaction and a rollback emits nothing", () => {
  test.each(people)("$name", async (row) => {
    const w = await world();
    await row.run(w);
    await w.uow.commit();
    const events = (await after(w.head)).filter(e => e.type === EventType.ProjectPeopleChanged);
    expect(events.map(e => e.subject)).toEqual([w.project.id]);
    expect(events[0]!.data).toEqual({ project_id: w.project.id, person_id: row.person, role: row.role, change: row.change, tenant: "acme" });
  });

  test("rollback", async () => {
    const w = await world();
    await w.uow.projectPeople.add(newProjectPerson({ projectId: w.project.id, person: "dee" }));
    await w.uow.rollback();
    expect(await after(w.head)).toEqual([]);
  });

  test("removing a person who is not there emits nothing", async () => {
    const w = await world();
    await w.uow.projectPeople.remove(w.project.id, "nobody");
    await w.uow.commit();
    expect(await after(w.head)).toEqual([]);
  });
});

describe("a project repo change emits project.updated", () => {
  const repo = (projectId: string) => newProjectRepo({ projectId, name: "r", path: "/project/r" });
  const changes = [
    { name: "add", run: async ({ uow, project }: World) => await uow.projects.addRepo(repo(project.id)) },
    { name: "update", run: async ({ uow, project }: World) => {
      const r = repo(project.id);
      await uow.projects.addRepo(r);
      await uow.projects.updateRepo({ ...r, name: "renamed" });
    } },
    { name: "remove", run: async ({ uow, project }: World) => {
      const r = repo(project.id);
      await uow.projects.addRepo(r);
      await uow.projects.removeRepo(project.id, r.id);
    } },
  ];
  test.each(changes)("$name", async (row) => {
    const w = await world();
    await row.run(w);
    await w.uow.commit();
    const events = (await after(w.head)).filter(e => e.type === EventType.ProjectUpdated);
    expect(events.length).toBeGreaterThan(0);
    expect(events[0]!.data).toEqual({ project_id: w.project.id, tenant: "acme", owner_id: w.project.ownerId });
  });
});
