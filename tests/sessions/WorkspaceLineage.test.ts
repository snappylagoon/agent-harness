import { afterAll, describe, expect, setDefaultTimeout, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { LineageKind, LineageOrigin } from "@agent-harness/core";
import type { AiCaller } from "@agent-harness/core";
import { runGit } from "@agent-harness/plugin-projects";
import type { GitRunner } from "@agent-harness/plugin-projects";
import { OwnerOnly } from "@agent-harness/sessions/Access";
import { newLineage } from "@agent-harness/sessions/records/index";
import { ProjectService } from "@agent-harness/sessions/services/Projects";
import { ProjectWorkspaceService } from "@agent-harness/sessions/services/ProjectWorkspaces";
import { fresh } from "../db/support";

setDefaultTimeout(60_000);

const ann: AiCaller = { id: "ann", name: null, kind: "user" };
const roots: string[] = [];
afterAll(() => {
  for (const root of roots) rmSync(root, { recursive: true, force: true });
});

async function world() {
  const root = mkdtempSync(join(tmpdir(), "lin-"));
  roots.push(root);
  const repo = join(root, "a");
  mkdirSync(repo);
  runGit(["init", "-q", "-b", "main"], repo);
  runGit(["config", "user.name", "t"], repo);
  runGit(["config", "user.email", "t@t"], repo);
  runGit(["commit", "-q", "--allow-empty", "-m", "first"], repo);
  const fail = { on: false };
  const git: GitRunner = (args, cwd, opts) => {
    if (fail.on && args[0] === "worktree" && args[1] === "add") throw new Error("boom");
    return runGit(args, cwd, opts);
  };
  const { uow, clock } = fresh();
  const access = new OwnerOnly("default");
  const projects = new ProjectService({ uow, clock, base: join(root, "projects"), tenant: "default", access });
  const { project } = await projects.create(ann, { name: "Demo", repos: [repo] });
  const service = new ProjectWorkspaceService({ uow, access, tenant: "default", projects, clock, runGit: git });
  return { service, uow, project, fail };
}

const row = (over: Partial<Parameters<typeof newLineage>[0]> = {}) =>
  newLineage({ tenant: "default", projectId: "p1", parentKind: LineageKind.TaskFolder, parentId: "p1/a", childKind: LineageKind.TaskFolder, childId: "p1/b", origin: LineageOrigin.Cli, createdBy: "ann", ...over });

describe("the wire values", () => {
  test.each([
    [LineageOrigin, { Orchestrator: "orchestrator", Cli: "cli", Manual: "manual" } as const],
    [LineageKind, { Project: "project", TaskFolder: "task_folder", Session: "session" } as const],
  ])("%j", (actual, expected) => {
    expect({ ...actual }).toEqual(expected);
  });
});

describe("the lineage repository", () => {
  test("a row is read back by project, by child and by parent, oldest first", async () => {
    const { uow } = fresh();
    const first = await uow.lineage.put(row({ id: "1" }));
    await uow.lineage.put(row({ id: "2", parentKind: LineageKind.Session, parentId: "s1", childId: "p1/c", origin: LineageOrigin.Orchestrator }));
    await uow.lineage.put(row({ id: "3", projectId: "p2" }));
    await uow.commit();
    expect(first.createdAt).not.toBeNull();
    expect((await uow.lineage.listByProject("default", "p1")).map((one) => one.id)).toEqual(["1", "2"]);
    expect((await uow.lineage.listByChild("default", LineageKind.TaskFolder, "p1/c")).map((one) => one.origin)).toEqual([LineageOrigin.Orchestrator]);
    expect((await uow.lineage.listByParent("default", LineageKind.TaskFolder, "p1/a")).map((one) => one.id)).toEqual(["1", "3"]);
    expect(await uow.lineage.listByProject("other", "p1")).toEqual([]);
  });

  test("a parent that does not exist is accepted", async () => {
    const { uow } = fresh();
    await uow.lineage.put(row({ parentId: "gone/never-made" }));
    await uow.commit();
    expect(await uow.lineage.listByParent("default", LineageKind.TaskFolder, "gone/never-made")).toHaveLength(1);
  });
});

describe("create writes the lineage", () => {
  test("with a parent: one row, child is the folder key; the row stays after the folder is removed", async () => {
    const { service, project } = await world();
    const parent = { kind: LineageKind.Session, id: "s1" };
    await service.create(ann, project.id, { name: "t1", parent, origin: LineageOrigin.Orchestrator });
    await service.remove(ann, project.id, "t1");
    expect(await service.lineage(ann, project.id)).toMatchObject([
      { projectId: project.id, parentKind: LineageKind.Session, parentId: "s1", childKind: LineageKind.TaskFolder, childId: `${project.id}/t1`, origin: LineageOrigin.Orchestrator, createdBy: "ann" },
    ]);
  });

  test("the origin defaults to manual", async () => {
    const { service, project } = await world();
    await service.create(ann, project.id, { name: "t1", parent: { kind: LineageKind.TaskFolder, id: "x/y" } });
    expect((await service.lineage(ann, project.id)).map((one) => one.origin)).toEqual([LineageOrigin.Manual]);
  });

  test("project history retains a branch and worktree after removal and does not duplicate a retried create", async () => {
    const { service, project } = await world();
    const made = await service.create(ann, project.id, { name: "t1", branch: "fix/account" });
    await service.create(ann, project.id, { name: "t1", branch: "fix/account" });
    await service.remove(ann, project.id, "t1");
    expect(await service.lineage(ann, project.id)).toMatchObject([{
      parentKind: LineageKind.Project, parentId: project.id, childId: `${project.id}/t1`,
      checkouts: [{ repo: "a", path: made.repos[0]!.path, branch: "fix/account", branchCreated: true }],
    }]);
  });

  test("a failed create writes no row", async () => {
    const { service, project, fail } = await world();
    fail.on = true;
    await service.create(ann, project.id, { name: "t1", parent: { kind: LineageKind.Session, id: "s1" } }).catch(() => null);
    expect(await service.lineage(ann, project.id)).toEqual([]);
  });

  test("a failed lineage write does not fail the create", async () => {
    const { service, uow, project } = await world();
    uow.lineage.put = async () => {
      throw new Error("db down");
    };
    const made = await service.create(ann, project.id, { name: "t1", parent: { kind: LineageKind.Session, id: "s1" } });
    expect(made.repos).toHaveLength(1);
  });
});
