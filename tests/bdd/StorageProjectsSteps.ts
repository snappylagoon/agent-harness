import { expect } from "bun:test";

import { newProject, newProjectPerson, newProjectRepo, newSessionProject } from "@agent-harness/sessions/records/index";
import { inUnit, storeOf } from "./StorageSteps";
import { steps } from "./Steps";
import { World } from "./World";

// The conformance steps of the projects tables: what every database must do the same (the two unique indexes, the compare-and-set).

const answerOf = async (work: () => Promise<unknown>): Promise<string> => await work().then(() => "accepted", () => "refused");

steps.step("project {string} of tenant {string} is created with repos {string}", async (world: World, slug: string, tenant: string, repos: string) => {
  await inUnit(storeOf(world), async (uow) => {
    const project = newProject({ tenant, name: slug, slug, rootPath: `/p/${slug}`, ownerId: "ann" });
    await uow.projects.create(project);
    for (const [position, name] of repos.split(",").entries()) {
      await uow.projects.addRepo(newProjectRepo({ projectId: project.id, name, path: `/p/${slug}/${name}`, position }));
    }
  });
});

steps.step("project {string} of tenant {string} reads back with repos {string}", async (world: World, slug: string, tenant: string, repos: string) => {
  await inUnit(storeOf(world), async (uow) => {
    const project = await uow.projects.getBySlug(tenant, slug);
    expect(project).toMatchObject({ slug, tenant, ownerId: "ann", kind: "folder", rootPath: `/p/${slug}` });
    expect((await uow.projects.get(tenant, project!.id))?.updatedAt).toEqual(project!.updatedAt);
    expect((await uow.projects.listRepos(project!.id)).map((repo) => repo.name).join(",")).toBe(repos);
    expect((await uow.projects.list(tenant, "ann")).map((one) => one.slug)).toEqual([slug]);
  });
});

steps.step("storing a second project {string} of tenant {string} with repo {string} is {string}", async (world: World, slug: string, tenant: string, repo: string, answer: string) => {
  const stored = await answerOf(async () =>
    await inUnit(storeOf(world), async (uow) => {
      const project = newProject({ tenant, name: slug, slug, rootPath: `/q/${slug}` });
      await uow.projects.create(project);
      await uow.projects.addRepo(newProjectRepo({ projectId: project.id, name: repo, path: `/q/${slug}/${repo}` }));
    }),
  );
  expect(stored).toBe(answer);
});

steps.step("adding the repo {string} to project {string} of tenant {string} is {string}", async (world: World, name: string, slug: string, tenant: string, answer: string) => {
  const added = await answerOf(async () =>
    await inUnit(storeOf(world), async (uow) => {
      const project = await uow.projects.getBySlug(tenant, slug);
      await uow.projects.addRepo(newProjectRepo({ projectId: project!.id, name, path: `/p/${slug}/${name}`, position: 5 }));
    }),
  );
  expect(added).toBe(answer);
});

steps.step("renaming project {string} of tenant {string} answers {string} with the current token and {string} with the stale one", async (world: World, slug: string, tenant: string, fresh: string, stale: string) => {
  await inUnit(storeOf(world), async (uow) => {
    const project = (await uow.projects.getBySlug(tenant, slug))!;
    const token = project.updatedAt;
    const first = await uow.projects.update({ ...project, name: "renamed", updatedAt: new Date(token.getTime() + 1000) }, token);
    const second = await uow.projects.update({ ...project, name: "again", updatedAt: new Date(token.getTime() + 2000) }, token);
    expect([String(first), String(second)]).toEqual([fresh, stale]);
    expect((await uow.projects.get(tenant, project.id))?.name).toBe("renamed");
  });
});

steps.step("session {string} and person {string} are bound to project {string} of tenant {string}", async (world: World, session: string, person: string, slug: string, tenant: string) => {
  await inUnit(storeOf(world), async (uow) => {
    const project = (await uow.projects.getBySlug(tenant, slug))!;
    await uow.sessionProjects.bind(newSessionProject({ sessionId: session, projectId: project.id, workspace: "/w" }));
    await uow.projectPeople.add(newProjectPerson({ projectId: project.id, person }));
    await uow.projectPeople.add(newProjectPerson({ projectId: project.id, person, role: "owner" }));
  });
});

steps.step("the binding of session {string} and the role of {string} in project {string} of tenant {string} read back, and removing the project leaves none", async (world: World, session: string, person: string, slug: string, tenant: string) => {
  await inUnit(storeOf(world), async (uow) => {
    const project = (await uow.projects.getBySlug(tenant, slug))!;
    expect(await uow.sessionProjects.get(session)).toEqual({ sessionId: session, projectId: project.id, workspace: "/w" });
    expect((await uow.sessionProjects.listByProject(project.id)).length).toBe(1);
    expect(await uow.projectPeople.list(project.id)).toEqual([{ projectId: project.id, person, role: "owner" }]);
    await uow.projects.remove(tenant, project.id);
    expect([await uow.projects.get(tenant, project.id), await uow.sessionProjects.get(session)]).toEqual([null, null]);
    expect([(await uow.projectPeople.list(project.id)).length, (await uow.projects.listRepos(project.id)).length]).toEqual([0, 0]);
  });
});
