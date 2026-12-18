import { afterAll, describe, expect, setDefaultTimeout, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { AiErrorCode, ProjectKind, ProjectRepoKind, ProjectRepoProbe } from "@agent-harness/core";
import type { AiCaller } from "@agent-harness/core";
import { GitError, runGit } from "@agent-harness/plugin-projects";
import type { GitRunner } from "@agent-harness/plugin-projects";
import { OwnerOnly } from "@agent-harness/sessions/Access";
import { ProjectService, PROJECT_SUBFOLDERS, lookupFolders } from "@agent-harness/sessions/services/Projects";
import { fresh } from "../db/support";

// These tests start real git processes; on a loaded Windows machine one takes over the 5 s default.
setDefaultTimeout(30_000);

const ann: AiCaller = { id: "ann", name: null, kind: "user" };
const bob: AiCaller = { id: "bob", name: null, kind: "user" };

const temp: string[] = [];
const scratch = (): string => {
  const dir = mkdtempSync(join(tmpdir(), "prj-"));
  temp.push(dir);
  return dir;
};
afterAll(() => {
  for (const dir of temp) rmSync(dir, { recursive: true, force: true });
});

/** A git repository with one commit, in a folder of its own. */
function gitRepo(name: string): string {
  const dir = join(scratch(), name);
  mkdirSync(dir);
  runGit(["init", "-q", "-b", "main"], dir);
  runGit(["-c", "user.name=t", "-c", "user.email=t@t", "commit", "-q", "--allow-empty", "-m", "first"], dir);
  return dir;
}

function plainFolder(name: string): string {
  const dir = join(scratch(), name);
  mkdirSync(dir);
  return dir;
}

function world(runGit?: GitRunner) {
  const { uow, clock } = fresh();
  const base = join(scratch(), "projects");
  const registered: string[] = [];
  const service = new ProjectService({
    uow,
    clock,
    base,
    tenant: "default",
    runGit,
    access: new OwnerOnly("default"),
    folders: { add: (path) => void registered.push(path), remove: (path) => void registered.splice(registered.indexOf(path), 1) },
  });
  return { service, base, uow, registered };
}

const code = async (work: Promise<unknown>): Promise<string | null> => await work.then(() => null, (error: { code?: string }) => error.code ?? "?");

describe("kind of a project", () => {
  const cases: readonly [string, () => string[], ProjectKind][] = [
    ["a git repo and a plain folder", () => [gitRepo("a"), plainFolder("b")], ProjectKind.Coding],
    ["plain folders only", () => [plainFolder("a"), plainFolder("b")], ProjectKind.Folder],
  ];
  for (const [name, paths, kind] of cases) {
    test(`${name} is ${kind}`, async () => {
      const { service } = world();
      const { project, repos } = await service.create(ann, { name: "Demo", repos: paths() });
      expect(project.kind).toBe(kind);
      expect(repos.map((repo) => repo.position)).toEqual([0, 1]);
    });
  }

  test("a pinned kind wins, and null gives the computed one back", async () => {
    const { service } = world();
    const { project } = await service.create(ann, { name: "Demo", repos: [gitRepo("a")] });
    expect((await service.update(ann, project.id, { kind: ProjectKind.Folder })).project.kind).toBe(ProjectKind.Folder);
    await service.addRepo(ann, project.id, { path: plainFolder("b") });
    expect((await service.get(ann, project.id)).project.kind).toBe(ProjectKind.Folder);
    expect((await service.update(ann, project.id, { kind: null })).project.kind).toBe(ProjectKind.Coding);
  });

  test("a folder that became git is coding after redetect", async () => {
    const { service } = world();
    const dir = plainFolder("late");
    const { project, repos } = await service.create(ann, { name: "Late", repos: [dir] });
    runGit(["init", "-q", "-b", "main"], dir);
    const again = await service.redetect(ann, project.id, repos[0]!.id);
    expect(again).toMatchObject({ kind: ProjectRepoKind.Git });
    expect(again.detected?.branch).toBeNull();
    expect((await service.get(ann, project.id)).project.kind).toBe(ProjectKind.Coding);
  });
});

describe("a repo is in a project once", () => {
  test("the same path, a subfolder of the top level and a linked worktree are refused", async () => {
    const { service } = world();
    const repo = gitRepo("main-repo");
    mkdirSync(join(repo, "src"));
    const tree = join(scratch(), "tree");
    runGit(["worktree", "add", "-q", tree, "-b", "side"], repo);
    const { project } = await service.create(ann, { name: "Once", repos: [repo] });
    for (const path of [repo, join(repo, "src"), tree]) {
      expect(await code(service.addRepo(ann, project.id, { path }))).toBe(AiErrorCode.ProjectRepoDuplicate);
    }
    expect(await service.listRepos(ann, project.id)).toHaveLength(1);
  });

  test("a default name that is taken is numbered, a given one is refused", async () => {
    const { service } = world();
    const { project } = await service.create(ann, { name: "Names", repos: [plainFolder("same")] });
    expect((await service.addRepo(ann, project.id, { path: plainFolder("same") })).name).toBe("same-2");
    expect(await code(service.addRepo(ann, project.id, { path: plainFolder("x"), name: "same" }))).toBe(AiErrorCode.ProjectRepoDuplicate);
  });

  test("a path that is not a folder is refused and the file tools get the repos", async () => {
    const { service, registered } = world();
    const file = join(scratch(), "f.txt");
    writeFileSync(file, "x");
    expect(await code(service.create(ann, { name: "Bad", repos: [file] }))).toBe(AiErrorCode.ProjectPathInvalid);
    const dir = plainFolder("ok");
    await service.add(ann, { path: dir });
    expect(registered).toHaveLength(1);
  });
});

describe("the project and its folder", () => {
  test("the layout is made, a rename keeps the slug, a taken slug gets a suffix", async () => {
    const { service, base } = world();
    const first = (await service.create(ann, { name: "My App" })).project;
    expect(first.slug).toBe("my-app");
    for (const sub of PROJECT_SUBFOLDERS) expect(existsSync(join(base, "my-app", sub))).toBe(true);
    expect((await service.update(ann, first.id, { name: "Renamed" })).project).toMatchObject({ name: "Renamed", slug: "my-app" });
    expect((await service.create(ann, { name: "my app" })).project.slug).toBe("my-app-2");
  });

  test("a project named for a folder is made by add", async () => {
    const { service } = world();
    const { project, repos } = await service.add(ann, { path: plainFolder("notes") });
    expect(project).toMatchObject({ name: "notes", kind: ProjectKind.Folder });
    expect(repos).toHaveLength(1);
  });

  test("an update from a stale read is a conflict", async () => {
    const { service, uow } = world();
    const { project } = await service.create(ann, { name: "Race" });
    await uow.commit();
    await service.update(ann, project.id, { name: "First" });
    expect(await code(service.update(ann, project.id, { name: "Second", expectedUpdatedAt: project.updatedAt }))).toBe(AiErrorCode.ProjectConflict);
  });

  test("remove deletes the project folder and keeps the linked repo", async () => {
    const { service, base } = world();
    const repo = gitRepo("keep");
    const { project } = await service.create(ann, { name: "Gone", repos: [repo] });
    await service.remove(ann, project.id);
    expect(existsSync(join(base, "gone"))).toBe(false);
    expect(existsSync(join(repo, ".git"))).toBe(true);
    expect(await code(service.get(ann, project.id))).toBe(AiErrorCode.ProjectNotFound);
  });

  test("another person's project is not found, and is not listed", async () => {
    const { service } = world();
    const { project } = await service.create(ann, { name: "Mine" });
    expect(await code(service.get(bob, project.id))).toBe(AiErrorCode.ProjectNotFound);
    expect(await service.list(bob)).toEqual([]);
    expect((await service.list(ann)).map((one) => one.id)).toEqual([project.id]);
  });
});

describe("a git that cannot answer", () => {
  // a runner that fails like a missing git until `down` is set false, then runs the real one
  const flaky = () => {
    const state = { down: true };
    const run: GitRunner = (args, cwd, options) => {
      if (state.down) throw new GitError("spawn git ENOENT", [...args], false);
      return runGit(args, cwd, options);
    };
    return { state, run };
  };

  test("a real repo is a coding project read from its files, and redetect upgrades the record once git answers", async () => {
    const { state, run } = flaky();
    const { service } = world(run);
    const repo = gitRepo("web");
    runGit(["remote", "add", "origin", "https://github.com/acme/web.git"], repo);
    const { project, repos } = await service.add(ann, { path: repo });
    expect(project.kind).toBe(ProjectKind.Coding);
    expect(repos[0]).toMatchObject({ kind: ProjectRepoKind.Git, detected: { probe: ProjectRepoProbe.Marker, branch: "main", remotes: [{ name: "origin", forge: "github", owner: "acme" }] } });
    expect(repos[0]!.detected?.warning).toContain("git could not be run");
    state.down = false;
    const again = await service.redetect(ann, project.id, repos[0]!.id);
    expect(again.detected).toMatchObject({ probe: ProjectRepoProbe.Git, branch: "main" });
    expect(again.detected?.warning).toBeUndefined();
  });

  test("listing the repos probes a stored marker repo again once, and the old warning clears when git answers", async () => {
    const { state, run } = flaky();
    const { service } = world(run);
    const { project } = await service.add(ann, { path: gitRepo("web") });
    expect(project.kind).toBe(ProjectKind.Coding);
    state.down = false;
    const [listed] = await service.listRepos(ann, project.id);
    expect(listed!.detected).toMatchObject({ probe: ProjectRepoProbe.Git, branch: "main" });
    expect(listed!.detected?.warning).toBeUndefined();
    expect((await service.get(ann, project.id)).repos[0]!.detected?.probe).toBe(ProjectRepoProbe.Git);
  });

  test("the same repo is still one repo of a project, and a plain folder stays a folder", async () => {
    const { run } = flaky();
    const { service } = world(run);
    const repo = gitRepo("web");
    mkdirSync(join(repo, "src"));
    const { project } = await service.create(ann, { name: "Once", repos: [repo] });
    expect(await code(service.addRepo(ann, project.id, { path: join(repo, "src") }))).toBe(AiErrorCode.ProjectRepoDuplicate);
    expect((await service.addRepo(ann, project.id, { path: plainFolder("notes") })).kind).toBe(ProjectRepoKind.Folder);
  });
});

describe("lookup with an async git runner", () => {
  const delay = async (ms: number): Promise<void> => await new Promise((done) => setTimeout(done, ms));
  const asyncRun = (ms: number): ((...args: Parameters<GitRunner>) => Promise<string>) => async (args, cwd, options) => {
    await delay(ms);
    return runGit(args, cwd, options);
  };

  const cases: readonly { name: string; path: (repo: string) => string; found: boolean }[] = [
    { name: "no match", path: () => gitRepo("other"), found: false },
    { name: "the same repo", path: (repo) => repo, found: true },
    {
      name: "a linked worktree of the repo",
      path: (repo) => {
        const linked = join(scratch(), "linked");
        runGit(["worktree", "add", "-q", "-b", "side", linked], repo);
        return linked;
      },
      found: true,
    },
    { name: "a path that is not a folder", path: (repo) => join(repo, "missing"), found: false },
  ];

  test.each(cases)("$name gives the same view as the sync runner", async ({ path, found }) => {
    const { service, uow } = world();
    const repo = gitRepo("main-repo");
    const { project } = await service.create(ann, { name: "P", repos: [repo] });
    const asked = path(repo);
    const sync = await service.lookup(ann, [asked]);
    const async = await new ProjectService({ uow, base: join(scratch(), "b"), tenant: "default", access: new OwnerOnly("default"), runGit: asyncRun(1) }).lookup(ann, [asked]);
    expect(async.map((view) => view?.project.id ?? null)).toEqual(sync.map((view) => view?.project.id ?? null));
    expect(async[0]?.project.id ?? null).toBe(found ? project.id : null);
  });

  test("lookupFolders uses no unit of work", async () => {
    const { service } = world();
    const repo = gitRepo("main-repo");
    await service.create(ann, { name: "P", repos: [repo] });
    const plan = await service.lookupPlan(ann);
    const found = await lookupFolders(plan, [repo], runGit);
    expect(found[0]?.project.name).toBe("P");
  });

  test("a slow async git leaves the event loop free", async () => {
    const { service } = world();
    const repo = gitRepo("main-repo");
    await service.create(ann, { name: "P", repos: [repo] });
    const plan = await service.lookupPlan(ann);
    let ticks = 0;
    const timer = setInterval(() => void ticks++, 10);
    await lookupFolders(plan, [repo], asyncRun(100));
    clearInterval(timer);
    expect(ticks).toBeGreaterThan(0);
  });
});
