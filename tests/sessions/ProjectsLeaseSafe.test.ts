import { afterEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { ManualClock } from "@agent-harness/core/Clock";
import { AiCallerSchema } from "@agent-harness/core/Caller";
import { createHost } from "@agent-harness/host";
import type { IHost } from "@agent-harness/host";
import { runGit, runGitAsync } from "@agent-harness/plugin-projects";
import type { GitRunnerLike } from "@agent-harness/plugin-projects";
import { OWNER_ONLY } from "@agent-harness/sessions/Access";
import { ProjectService } from "@agent-harness/sessions/services/Projects";
import { ProjectWorkspaceService } from "@agent-harness/sessions/services/ProjectWorkspaces";
import { runDetached } from "@agent-harness/storage";
import { openStorage } from "@agent-harness/storage/Storage";
import type { IStorage } from "@agent-harness/storage/Storage";

import { START } from "../db/support";

const ann = AiCallerSchema.parse({ id: "ann" });
const TENANT = "default";
const WITHIN_MS = 100;
const dirs: string[] = [];
const storages: IStorage[] = [];
const units: AsyncDisposable[] = [];
const hosts: IHost[] = [];

afterEach(async () => {
  await Promise.all(hosts.splice(0).map((host) => host.dispose()));
  for (const unit of units.splice(0)) await unit[Symbol.asyncDispose]();
  for (const storage of storages.splice(0)) await storage.close();
  for (const dir of dirs.splice(0)) {
    try {
      rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
    } catch {
    }
  }
});

/** A git runner that waits on a gate while it is armed, and reports that a call reached the gate. */
function blockingGit() {
  let armed = false;
  let release: () => void = () => undefined;
  let reached: () => void = () => undefined;
  let gate = Promise.resolve();
  let hit = Promise.resolve();
  const runner: GitRunnerLike = async (args, cwd, options) => {
    if (armed) {
      reached();
      await gate;
    }
    return await runGitAsync(args, cwd, options);
  };
  return {
    runner,
    arm(): void {
      armed = true;
      gate = new Promise<void>((resolve) => { release = resolve; });
      hit = new Promise<void>((resolve) => { reached = resolve; });
    },
    get reached(): Promise<void> { return hit; },
    open(): void { armed = false; release(); },
  };
}

function makeRepo(dir: string, name: string): string {
  const path = join(dir, name);
  mkdirSync(path, { recursive: true });
  runGit(["init", "-q", "-b", "main"], path);
  writeFileSync(join(path, "a.txt"), "a\n");
  runGit(["add", "."], path);
  runGit(["-c", "user.name=t", "-c", "user.email=t@t", "commit", "-q", "-m", "first"], path);
  return path;
}

/** Fails if the promise is not settled in time: a lease held across the blocked git call would make it wait. */
async function within<T>(work: Promise<T>, what: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Error(`${what} waited more than ${WITHIN_MS} ms`)), WITHIN_MS); });
  try {
    return await Promise.race([work, late]);
  } finally {
    clearTimeout(timer);
  }
}

async function world() {
  const root = mkdtempSync(join(tmpdir(), "agha-lease-safe-"));
  dirs.push(root);
  const storage = await openStorage(`libsql:${join(root, "db.sqlite").replaceAll("\\", "/")}`, { clock: new ManualClock(START), poolSize: 2 });
  storages.push(storage);
  await storage.createSchema();
  const git = blockingGit();
  const base = join(root, "projects");
  const uow = await storage.unitOfWork("service");
  units.push(uow);
  const projects = new ProjectService({ uow, access: OWNER_ONLY, tenant: TENANT, base, runGit: git.runner });
  const workspaces = new ProjectWorkspaceService({ uow, access: OWNER_ONLY, tenant: TENANT, projects, runGit: git.runner });
  const repo = makeRepo(root, "web");
  const view = await projects.create(ann, { name: "Demo", repos: [repo] });
  await uow.commit();
  const other = async <T>(work: (unit: Awaited<ReturnType<IStorage["unitOfWork"]>>) => Promise<T>): Promise<T> =>
    await runDetached(async () => {
      const unit = await storage.unitOfWork("other");
      try {
        const result = await work(unit);
        await unit.commit();
        return result;
      } finally {
        await unit[Symbol.asyncDispose]();
      }
    });
  return { root, git, projects, workspaces, repo, project: view.project, uow, other };
}

type World = Awaited<ReturnType<typeof world>>;

const scenarios: readonly { readonly name: string; readonly prepare?: (w: World) => Promise<void>; readonly run: (w: World) => Promise<unknown> }[] = [
  { name: "project create with a repo", run: async (w) => await w.projects.create(ann, { name: "Second", repos: [makeRepo(w.root, "api")] }) },
  { name: "workspace create", run: async (w) => await w.workspaces.create(ann, w.project.id, { name: "feat" }) },
  { name: "workspace sync", prepare: async (w) => { await w.workspaces.create(ann, w.project.id, { name: "feat" }); await w.uow.commit(); }, run: async (w) => await w.workspaces.sync(ann, w.project.id, { name: "feat" }) },
  { name: "workspace remove", prepare: async (w) => { await w.workspaces.create(ann, w.project.id, { name: "feat" }); await w.uow.commit(); }, run: async (w) => await w.workspaces.remove(ann, w.project.id, "feat", { force: true }) },
  { name: "workspace recreate", prepare: async (w) => { await w.workspaces.create(ann, w.project.id, { name: "feat" }); await w.uow.commit(); }, run: async (w) => await w.workspaces.recreate(ann, w.project.id, "feat") },
];

describe("a service git call frees the lease", () => {
  test.each(scenarios)("$name: a second unit takes the lease while git is blocked", async ({ prepare, run }) => {
    const w = await world();
    await prepare?.(w);
    w.git.arm();
    const call = runDetached(() => run(w));
    try {
      await within(w.git.reached, "git");
      expect((w.uow as unknown as { holdsLease(): boolean }).holdsLease()).toBe(false);
      await within(w.other(async (unit) => await unit.projects.list(TENANT)), "a second unit");
    } finally {
      w.git.open();
    }
    await call;
  });
});

describe("a host method frees the lease across git", () => {
  async function open(git: GitRunnerLike) {
    const dir = mkdtempSync(join(tmpdir(), "agha-lease-host-"));
    dirs.push(dir);
    const host = await createHost({
      plugins: [
        { id: "storage", module: "@agent-harness/plugin-storage/Storage", options: { url: `libsql:${dir.replaceAll("\\", "/")}/host.db` } },
        { id: "fake", module: "@agent-harness/plugin-providers/Fake", options: { replies: [] } },
        { id: "own", module: "@agent-harness/plugin-harnesses/AgentHarness" },
        { id: "router", module: "@agent-harness/plugin-harnesses/Router" },
      ] as never,
      projects: join(dir, "projects"),
      workspaceFolders: join(dir, "state", "workspace-folders.json"),
      agent: { model: "fake:scripted" },
      embedding: "none",
      loops: { embedding: false, files: false, recovery: false, turns: false } as never,
      projectsGit: git,
    });
    hosts.push(host);
    return { host, dir };
  }

  const hostScenarios: readonly { readonly name: string; readonly run: (host: IHost, dir: string, projectId: string) => Promise<unknown> }[] = [
    { name: "hostCreateProject", run: async (host, dir) => await host.createProject({ caller: ann, name: "Other", repos: [makeRepo(dir, "api")] }) },
    { name: "hostCreateProjectWorkspace", run: async (host, _dir, projectId) => await host.createProjectWorkspace({ caller: ann, projectId, name: "feat" }) },
  ];

  test.each(hostScenarios)("$name: a second unit takes the lease while git is blocked", async ({ run }) => {
    const git = blockingGit();
    const { host, dir } = await open(git.runner);
    const made = await host.createProject({ caller: ann, name: "Demo", repos: [makeRepo(dir, "web")] });
    git.arm();
    const call = run(host, dir, made.project.id);
    try {
      await within(git.reached, "git");
      await within(host.withEnv(async (env) => await env.uow.projects.list(host.tenant)), "a second unit");
    } finally {
      git.open();
    }
    await call;
  });
});
