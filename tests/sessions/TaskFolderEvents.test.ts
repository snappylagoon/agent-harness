import { afterAll, describe, expect, setDefaultTimeout, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { AiErrorCode, TaskFolderPhase } from "@agent-harness/core";
import type { AiCaller } from "@agent-harness/core";
import { runGit } from "@agent-harness/plugin-projects";
import type { GitRunner } from "@agent-harness/plugin-projects";
import { OwnerOnly } from "@agent-harness/sessions/Access";
import { ProjectService } from "@agent-harness/sessions/services/Projects";
import { ProjectWorkspaceService, TaskFolderPublishKind } from "@agent-harness/sessions/services/ProjectWorkspaces";
import type { TaskFolderPublication } from "@agent-harness/sessions/services/ProjectWorkspaces";
import { fresh } from "../db/support";

setDefaultTimeout(30_000);

const ann: AiCaller = { id: "ann", name: null, kind: "user" };
const temp: string[] = [];
const scratch = (): string => {
  const dir = mkdtempSync(join(tmpdir(), "tfe-"));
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
  runGit(["config", "user.name", "t"], dir);
  runGit(["config", "user.email", "t@t"], dir);
  runGit(["commit", "-q", "--allow-empty", "-m", "first"], dir);
  return dir;
}

type Published = { kind: string; data: TaskFolderPublication; onDisk: boolean };

async function world(options: { failPublish?: boolean } = {}) {
  const failAt: { repo: string | null } = { repo: null };
  const runGitFake: GitRunner = (args, cwd, opts) => {
    if (failAt.repo !== null && args[0] === "worktree" && args[1] === "add" && cwd?.endsWith(failAt.repo) === true) throw new Error("boom");
    return runGit(args, cwd, opts);
  };
  const { uow, clock } = fresh();
  const access = new OwnerOnly("default");
  const projects = new ProjectService({ uow, clock, base: join(scratch(), "projects"), tenant: "default", access });
  const folder = join(scratch(), "plain");
  mkdirSync(folder);
  const { project } = await projects.create(ann, { name: "Demo", repos: [gitRepo("a"), gitRepo("b"), folder] });
  const published: Published[] = [];
  const root = (name: string): string => join(project.rootPath, "workspaces", name);
  const publish = async (kind: string, data: TaskFolderPublication): Promise<void> => {
    published.push({ kind, data, onDisk: existsSync(root(data.name)) });
    if (options.failPublish === true) throw new Error("bus down");
  };
  const service = new ProjectWorkspaceService({ uow, access, tenant: "default", projects, clock, runGit: runGitFake, publish });
  return { service, project, published, failAt, root };
}

const code = async (work: Promise<unknown>): Promise<string | null> => await work.then(() => null, (error: { code?: string }) => error.code ?? "?");

describe("create", () => {
  test("publishes once, after the folder exists, with the repos and the branch map", async () => {
    const { service, project, published } = await world();
    await service.create(ann, project.id, { name: "Fix login" });
    expect(published).toEqual([
      {
        kind: TaskFolderPublishKind.Created,
        onDisk: true,
        data: { project_id: project.id, name: "Fix login", repos: ["a", "b", "plain"], branches: { a: "Fix-login", b: "Fix-login", plain: null }, phase: TaskFolderPhase.Ready },
      },
    ]);
  });

  test("publishes nothing when a repo fails and the call rolls back", async () => {
    const { service, project, published, failAt, root } = await world();
    failAt.repo = "b";
    expect(await code(service.create(ann, project.id, { name: "t1" }))).not.toBeNull();
    expect(existsSync(root("t1"))).toBe(false);
    expect(published).toEqual([]);
  });

  test("a publish failure does not fail the call", async () => {
    const { service, project, published, root } = await world({ failPublish: true });
    await service.create(ann, project.id, { name: "t1" });
    expect(existsSync(root("t1"))).toBe(true);
    expect(published).toHaveLength(1);
  });
});

describe("remove", () => {
  test("publishes once, after the folder is gone, with identity only", async () => {
    const { service, project, published } = await world();
    await service.create(ann, project.id, { name: "t1" });
    published.length = 0;
    await service.remove(ann, project.id, "t1");
    expect(published).toEqual([{ kind: TaskFolderPublishKind.Removed, onDisk: false, data: { project_id: project.id, name: "t1" } }]);
  });

  test("a missing folder publishes nothing", async () => {
    const { service, project, published } = await world();
    expect(await code(service.remove(ann, project.id, "nope"))).toBe(AiErrorCode.WorktreeNotFound);
    expect(published).toEqual([]);
  });

  test("a second remove that waited behind the first publishes nothing", async () => {
    const { service, project, published } = await world();
    await service.create(ann, project.id, { name: "t1" });
    published.length = 0;
    await Promise.all([service.remove(ann, project.id, "t1"), service.remove(ann, project.id, "t1")]);
    expect(published.map((one) => one.kind)).toEqual([TaskFolderPublishKind.Removed]);
  });

  test("a refused remove (dirty folder) publishes nothing", async () => {
    const { service, project, published, root } = await world();
    await service.create(ann, project.id, { name: "t1" });
    published.length = 0;
    await Bun.write(join(root("t1"), "a", "new.txt"), "x");
    expect(await code(service.remove(ann, project.id, "t1"))).toBe(AiErrorCode.WorktreeDirty);
    expect(published).toEqual([]);
  });
});
