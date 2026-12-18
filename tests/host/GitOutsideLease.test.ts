import { afterEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { AiCallerSchema } from "@agent-harness/core/Caller";
import { createHost } from "@agent-harness/host";
import type { IHost } from "@agent-harness/host";
import { GitError, runGit, runGitAsync } from "@agent-harness/plugin-projects";
import type { GitRunnerLike } from "@agent-harness/plugin-projects";

// Git for the projects runs off the event loop and outside the database lease (docs/HOST.md, "Git and the lease"): a slow git call
// must not stop the timers of the process, and must not keep another request waiting for the one unit of work.

const ann = AiCallerSchema.parse({ id: "ann" });
const SLOW_MS = 300;
const dirs: string[] = [];
const hosts: IHost[] = [];

/** The runner of the host: real and sync while a project is made, then a slow async fake that counts its calls. */
const git = { slow: false, calls: 0 };
const runner: GitRunnerLike = (args, cwd, options) => {
  if (!git.slow) return runGit(args, cwd, options);
  git.calls += 1;
  return new Promise<string>((_, reject) => setTimeout(() => reject(new GitError("slow git", [...args], false)), SLOW_MS));
};

async function open(extra: { projectsGit?: GitRunnerLike } = { projectsGit: runner }) {
  const dir = mkdtempSync(join(tmpdir(), "host-lease-"));
  dirs.push(dir);
  git.slow = false;
  git.calls = 0;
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
    ...extra,
  });
  hosts.push(host);
  return { host, dir };
}

function gitRepo(dir: string, name: string): string {
  const path = join(dir, name);
  mkdirSync(path, { recursive: true });
  runGit(["init", "-q", "-b", "main"], path);
  runGit(["-c", "user.name=t", "-c", "user.email=t@t", "commit", "-q", "--allow-empty", "-m", "first"], path);
  return path;
}

/** How many times a 20 ms timer fires while `work` runs. */
async function ticksDuring(work: Promise<unknown>): Promise<number> {
  let ticks = 0;
  const timer = setInterval(() => (ticks += 1), 20);
  try {
    await work;
  } finally {
    clearInterval(timer);
  }
  return ticks;
}

afterEach(async () => {
  await Promise.all(hosts.splice(0).map((host) => host.dispose()));
  for (const dir of dirs.splice(0)) {
    try {
      rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
    } catch {
      // a file the OS still holds is a temp file: left for it
    }
  }
});

describe("git for the projects", () => {
  test("a host given no runner uses the async one", async () => {
    const { host } = await open({});
    expect(host.projectsGit).toBe(runGitAsync);
  });

  test("workspace.folders.list keeps the event loop free while git is slow", async () => {
    const { host, dir } = await open();
    const made = await host.createProject({ caller: ann, name: "Mine", repos: [gitRepo(dir, "api")] });
    await host.addWorkspaceFolder({ caller: ann, path: made.repos[0]!.path, access: "ask" });
    git.slow = true;
    const ticks = await ticksDuring(host.listWorkspaceFoldersWithProjects({ caller: ann }));
    expect(git.calls).toBeGreaterThan(0);
    expect(ticks).toBeGreaterThanOrEqual(5);
  });

  test("projects.workspaces.list holds no lease while it runs git: another request finishes at once", async () => {
    const { host, dir } = await open();
    const made = await host.createProject({ caller: ann, name: "Mine", repos: [gitRepo(dir, "api")] });
    git.slow = true;
    const listing = host.listProjectWorkspaces({ caller: ann, projectId: made.project.id });
    let beside = Number.POSITIVE_INFINITY;
    const started = Date.now();
    await host.listSessions({ caller: ann } as never).then(() => (beside = Date.now() - started));
    await listing;
    expect(beside).toBeLessThan(100);
  });
});
