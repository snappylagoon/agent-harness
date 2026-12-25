import { afterAll, describe, expect, setDefaultTimeout, test } from "bun:test";
import { appendFileSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { AiErrorCode } from "@agent-harness/core";
import type { AiCaller } from "@agent-harness/core";
import { runGit } from "@agent-harness/plugin-projects";
import { OwnerOnly } from "@agent-harness/sessions/Access";
import { SessionError } from "@agent-harness/sessions/Errors";
import { ProjectService } from "@agent-harness/sessions/services/Projects";
import { ProjectWorkspaceService } from "@agent-harness/sessions/services/ProjectWorkspaces";
import type { ProjectWorkspaceServiceOptions } from "@agent-harness/sessions/services/ProjectWorkspaces";
import { fresh } from "../db/support";

setDefaultTimeout(30_000);

const ann: AiCaller = { id: "ann", name: null, kind: "user" };
const temp: string[] = [];
const scratch = (): string => {
  const dir = mkdtempSync(join(tmpdir(), "wrs-"));
  temp.push(dir);
  return dir;
};
afterAll(() => {
  for (const dir of temp) rmSync(dir, { recursive: true, force: true });
});

async function world(extra: Partial<ProjectWorkspaceServiceOptions> = {}) {
  const repo = join(scratch(), "a");
  mkdirSync(repo);
  runGit(["init", "-q", "-b", "main"], repo);
  runGit(["config", "user.name", "t"], repo);
  runGit(["config", "user.email", "t@t"], repo);
  runGit(["commit", "-q", "--allow-empty", "-m", "first"], repo);
  appendFileSync(join(repo, ".git", "info", "exclude"), "*.env\n");
  const { uow, clock } = fresh();
  const access = new OwnerOnly("default");
  const projects = new ProjectService({ uow, clock, base: join(scratch(), "projects"), tenant: "default", access });
  const { project } = await projects.create(ann, { name: "Demo", repos: [repo] });
  const service = new ProjectWorkspaceService({ uow, access, tenant: "default", projects, clock, ...extra });
  const made = await service.create(ann, project.id, { name: "t" });
  return { service, project, repo, dir: made.repos[0]?.path ?? "", root: join(project.rootPath, "workspaces", "t") };
}

const failure = async (work: Promise<unknown>): Promise<SessionError | null> => await work.then(() => null, (error: SessionError) => error);

describe("remove refuses a protected path", () => {
  test.each([
    ["the home folder", "home", false],
    ["the home folder, forced", "home", true],
    ["a folder that holds another worktree", "contains_worktree", false],
    ["a folder that holds another worktree, forced", "contains_worktree", true],
  ])("%s", async (_label, reason, force) => {
    const { service, project, repo, root } = await world();
    if (reason === "home") {
      const again = new ProjectWorkspaceService({ ...(service as unknown as { options: ProjectWorkspaceServiceOptions }).options, home: root });
      expect((await failure(again.remove(ann, project.id, "t", { force })))?.code).toBe(AiErrorCode.ProtectedPath);
      return;
    }
    runGit(["worktree", "add", "-q", "-b", "inner", join(root, "a", "inner")], repo);
    const error = await failure(service.remove(ann, project.id, "t", { force }));
    expect(error?.code).toBe(AiErrorCode.ProtectedPath);
    expect(error?.detail?.reason).toBe(reason);
  });
});


describe("remove refuses files at risk", () => {
  test("an ignored file with no copy is listed, and force removes the folder", async () => {
    const { service, project, dir } = await world();
    writeFileSync(join(dir, "secret.env"), "k=1");
    const error = await failure(service.remove(ann, project.id, "t"));
    expect(error?.code).toBe(AiErrorCode.WorktreeAtRisk);
    expect(error?.detail).toEqual({ atRisk: [{ repo: "a", files: ["secret.env"] }], complete: true });
    await service.remove(ann, project.id, "t", { force: true });
    expect(await service.list(ann, project.id)).toEqual([]);
  });

  test("an identical copy in the main checkout is not at risk", async () => {
    const { service, project, repo, dir } = await world();
    writeFileSync(join(dir, "secret.env"), "k=1");
    writeFileSync(join(repo, "secret.env"), "k=1");
    await service.remove(ann, project.id, "t");
    expect(await service.list(ann, project.id)).toEqual([]);
  });

  test("a scan that runs out of time returns what it found and still refuses", async () => {
    let calls = 0;
    const { service, project, dir } = await world({ atRiskNow: () => (++calls <= 2 ? 0 : 1_000_000) });
    writeFileSync(join(dir, "a.env"), "1");
    writeFileSync(join(dir, "b.env"), "2");
    const error = await failure(service.remove(ann, project.id, "t"));
    expect(error?.code).toBe(AiErrorCode.WorktreeAtRisk);
    expect(error?.detail).toEqual({ atRisk: [{ repo: "a", files: ["a.env"] }], complete: false });
  });
});

describe("remove keeps a detached head", () => {
  test("the commit stays on preserved/<name>, also with force", async () => {
    const { service, project, repo, dir } = await world();
    runGit(["checkout", "-q", "--detach"], dir);
    runGit(["commit", "-q", "--allow-empty", "-m", "loose"], dir);
    const commit = runGit(["rev-parse", "HEAD"], dir);
    await service.remove(ann, project.id, "t", { force: true });
    expect(runGit(["rev-parse", "preserved/t"], repo)).toBe(commit);
  });
});

describe("remove reports what happened to each branch", () => {
  test("a merged branch is deleted", async () => {
    const { service, project, repo } = await world();
    const removed = await service.remove(ann, project.id, "t");
    expect(removed).toEqual({ repos: [{ repo: "a", branch: { name: "t", deleted: true } }] });
    expect(runGit(["branch", "--list", "t"], repo)).toBe("");
  });

  test("an unmerged branch is kept with force", async () => {
    const { service, project, repo, dir } = await world();
    runGit(["config", "user.name", "t"], dir);
    runGit(["config", "user.email", "t@t"], dir);
    runGit(["commit", "-q", "--allow-empty", "-m", "work"], dir);
    const removed = await service.remove(ann, project.id, "t", { force: true });
    expect(removed).toEqual({ repos: [{ repo: "a", branch: { name: "t", kept: true, reason: "unmerged" } }] });
    expect(runGit(["branch", "--list", "t"], repo)).toContain("t");
  });

  test("a half-removed orphan task folder (already unregistered by git, leftover files and junctions on disk) removes cleanly, preserves external link targets, and cleans up a merged branch", async () => {
    const { service, project, repo, dir, root } = await world();
    const shared = join(repo, "shared_nm");
    mkdirSync(shared);
    writeFileSync(join(shared, "pkg.js"), "preserve-me");

    // Simulate git worktree remove failing halfway: unregister .git/worktrees/a and dir/.git, leave files + junction
    rmSync(join(repo, ".git", "worktrees"), { recursive: true, force: true });
    rmSync(join(dir, ".git"), { force: true });
    mkdirSync(join(dir, "leftover"), { recursive: true });
    writeFileSync(join(dir, "leftover", "artifact.txt"), "leftover");
    symlinkSync(shared, join(dir, "node_modules"), process.platform === "win32" ? "junction" : "dir");

    const removed = await service.remove(ann, project.id, "t");
    expect(removed).toEqual({ repos: [{ repo: "a", branch: { name: "t", deleted: true } }] });
    expect(existsSync(root)).toBe(false);
    expect(readFileSync(join(shared, "pkg.js"), "utf8")).toBe("preserve-me");
    expect(runGit(["branch", "--list", "t"], repo)).toBe("");
  });
});
