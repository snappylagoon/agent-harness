import { afterAll, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { AiErrorCode, ProjectRepoKind, ProjectRepoSource, ProjectRole } from "@agent-harness/core";
import type { AiCaller } from "@agent-harness/core";
import { runGit } from "@agent-harness/plugin-projects";
import { OwnerOnly } from "@agent-harness/sessions/Access";
import { ProjectService } from "@agent-harness/sessions/services/Projects";
import { fresh } from "../db/support";

const user = (id: string): AiCaller => ({ id, name: null, kind: "user" });
const [ann, bob, cy] = [user("ann"), user("bob"), user("cy")];

const temp: string[] = [];
const scratch = (): string => {
  const dir = mkdtempSync(join(tmpdir(), "prp-"));
  temp.push(dir);
  return dir;
};
afterAll(() => {
  for (const dir of temp) rmSync(dir, { recursive: true, force: true });
});

function gitRepo(name: string): string {
  const dir = join(scratch(), name);
  mkdirSync(dir);
  runGit(["init", "-q", "-b", "main"], dir);
  writeFileSync(join(dir, "a.txt"), "a");
  runGit(["add", "."], dir);
  runGit(["-c", "user.name=t", "-c", "user.email=t@t", "commit", "-q", "-m", "first"], dir);
  return dir;
}

function world() {
  const { uow, clock } = fresh();
  const registered: string[] = [];
  const service = new ProjectService({
    uow,
    clock,
    base: join(scratch(), "projects"),
    tenant: "default",
    access: new OwnerOnly("default"),
    folders: { add: (path) => void registered.push(path), remove: (path) => void registered.splice(registered.indexOf(path), 1) },
  });
  return { service, registered };
}

const code = async (work: Promise<unknown>): Promise<string | null> => await work.then(() => null, (error: { code?: string }) => error.code ?? "?");

describe("clone by url", () => {
  test("a local repo is cloned under repos/, detected as git, and registered", async () => {
    const { service, registered } = world();
    const source = gitRepo("origin");
    const { project } = await service.create(ann, { name: "Clone" });
    const repo = await service.addRepo(ann, project.id, { url: source });
    expect(repo).toMatchObject({ name: "origin", source: ProjectRepoSource.Cloned, kind: ProjectRepoKind.Git, path: join(project.rootPath, "repos", "origin") });
    expect(repo.detected?.branch).toBe("main");
    expect(registered).toEqual([repo.path]);
    expect((await service.get(ann, project.id)).project.kind).toBe("coding");
  });

  test("exactly one of path and url", async () => {
    const { service } = world();
    const { project } = await service.create(ann, { name: "Both" });
    expect(await code(service.addRepo(ann, project.id, {}))).toBe(AiErrorCode.ProjectPathInvalid);
    expect(await code(service.addRepo(ann, project.id, { path: scratch(), url: scratch() }))).toBe(AiErrorCode.ProjectPathInvalid);
  });

  test("a refused url and a failed clone leave no folder, and no message holds the token", async () => {
    const { service } = world();
    const { project } = await service.create(ann, { name: "Fail" });
    expect(await code(service.addRepo(ann, project.id, { url: "http://example.com/a/b.git" }))).toBe(AiErrorCode.ProjectUrlInvalid);
    const failed = await service.addRepo(ann, project.id, { url: "https://user:S3CRET@127.0.0.1:1/a/b.git" }).then(() => null, (error: Error & { code?: string }) => error);
    expect(failed).toMatchObject({ code: AiErrorCode.ProjectCloneFailed });
    expect(failed?.message).not.toContain("S3CRET");
    expect(readdirSync(join(project.rootPath, "repos"))).toEqual([]);
  });

  test("removing: a clean clone is deleted, a dirty one needs force, a linked repo stays", async () => {
    const { service } = world();
    const { project } = await service.create(ann, { name: "Rm" });
    const clone = await service.addRepo(ann, project.id, { url: gitRepo("one") });
    writeFileSync(join(clone.path, "new.txt"), "x");
    expect(await code(service.removeRepo(ann, project.id, clone.id))).toBe(AiErrorCode.ProjectRepoDirty);
    expect(existsSync(clone.path)).toBe(true);
    await service.removeRepo(ann, project.id, clone.id, { force: true });
    expect(existsSync(clone.path)).toBe(false);
    const clean = await service.addRepo(ann, project.id, { url: gitRepo("two") });
    await service.removeRepo(ann, project.id, clean.name);
    expect(existsSync(clean.path)).toBe(false);
    const linked = gitRepo("linked");
    const row = await service.addRepo(ann, project.id, { path: linked });
    await service.removeRepo(ann, project.id, row.id);
    expect(existsSync(linked)).toBe(true);
    expect(await service.listRepos(ann, project.id)).toEqual([]);
  }, 30_000); // Real git clones and removals are slower than the 5 s default on Windows.
});

describe("people and roles", () => {
  test("a second person has no project until added, then sees it", async () => {
    const { service } = world();
    const { project } = await service.create(ann, { name: "Shared" });
    expect(await code(service.get(bob, project.id))).toBe(AiErrorCode.ProjectNotFound);
    expect(await service.list(bob)).toEqual([]);
    await service.addPerson(ann, project.id, { person: "bob" });
    expect((await service.get(bob, project.id)).project.id).toBe(project.id);
    expect((await service.list(bob)).map((one) => one.id)).toEqual([project.id]);
    expect(await service.listPeople(bob, project.id)).toEqual([{ projectId: project.id, person: "bob", role: ProjectRole.Viewer }]);
  });

  const writes: readonly [ProjectRole, string | null][] = [
    [ProjectRole.Viewer, AiErrorCode.ProjectForbidden],
    [ProjectRole.Editor, null],
  ];
  for (const [role, expected] of writes) {
    test(`a ${role} writing gives ${expected ?? "success"}`, async () => {
      const { service } = world();
      const { project } = await service.create(ann, { name: "Roles" });
      await service.addPerson(ann, project.id, { person: "bob", role });
      expect(await code(service.addRepo(bob, project.id, { path: scratch() }))).toBe(expected);
    });
  }

  test("only an admin changes people; the owner cannot be added or removed; removing an absent person is a no-op", async () => {
    const { service } = world();
    const { project } = await service.create(ann, { name: "Admin" });
    await service.addPerson(ann, project.id, { person: " bob ", role: ProjectRole.Viewer });
    expect(await code(service.addPerson(bob, project.id, { person: "cy" }))).toBe(AiErrorCode.ProjectForbidden);
    expect(await code(service.removePerson(ann, project.id, "ann"))).toBe(AiErrorCode.ProjectOwnerRequired);
    expect(await code(service.addPerson(ann, project.id, { person: "ann", role: ProjectRole.Viewer }))).toBe(AiErrorCode.ProjectOwnerRequired);
    expect(await code(service.removePerson(ann, project.id, "nobody"))).toBeNull();
    await service.removePerson(ann, project.id, "bob");
    expect(await code(service.get(bob, project.id))).toBe(AiErrorCode.ProjectNotFound);
  });

  test("no rows means owner only", async () => {
    const { service } = world();
    const { project } = await service.create(ann, { name: "Solo" });
    for (const other of [bob, cy]) expect(await code(service.get(other, project.id))).toBe(AiErrorCode.ProjectNotFound);
  });
});
