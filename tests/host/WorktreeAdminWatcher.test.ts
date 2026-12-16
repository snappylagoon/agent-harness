import { afterAll, expect, setDefaultTimeout, test } from "bun:test";
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { runGit, scanWorktrees } from "@agent-harness/plugin-projects";
import { WorktreeAdminWatcher } from "@agent-harness/host/taskfolders";
import { EventType } from "@agent-harness/event-bus";
import type { Bus } from "@agent-harness/event-bus";
import { WorktreeWatchService } from "@agent-harness/host/methods/ProjectWorktreeWatch";

setDefaultTimeout(60_000);

const temp: string[] = [];
afterAll(() => {
  for (const dir of temp) rmSync(dir, { recursive: true, force: true });
});

async function repo(): Promise<{ readonly dir: string; readonly commonDir: string; readonly outside: string }> {
  const base = realpathSync.native(mkdtempSync(join(tmpdir(), "wwatch-")));
  temp.push(base);
  const dir = join(base, "repo");
  mkdirSync(dir);
  runGit(["init", "-q", "-b", "main"], dir);
  runGit(["config", "user.name", "t"], dir);
  runGit(["config", "user.email", "t@t"], dir);
  runGit(["commit", "-q", "--allow-empty", "-m", "first"], dir);
  return { dir, commonDir: (await scanWorktrees(dir)).commonDir, outside: join(base, "outside") };
}

/** Runs `git worktree add` in a child process that is not part of the service, and waits for it. */
async function addFromOutside(dir: string, dest: string): Promise<void> {
  const child = Bun.spawn(["git", "worktree", "add", "-q", "-b", "ext", dest], { cwd: dir, stdout: "ignore", stderr: "ignore", windowsHide: true });
  expect(await child.exited).toBe(0);
}

const waitFor = async (condition: () => boolean, what: string, ms = 8_000): Promise<void> => {
  const until = Date.now() + ms;
  while (!condition()) {
    if (Date.now() > until) throw new Error(`STALE: ${what}`);
    await new Promise((done) => setTimeout(done, 25));
  }
};

test("a worktree added by a child process outside the service is announced once", async () => {
  const { dir, commonDir, outside } = await repo();
  const changes: string[][] = [];
  const watcher = new WorktreeAdminWatcher({ onChange: (change) => changes.push([...change.projectIds]), pollMs: 400 });
  try {
    watcher.track("p1", commonDir);
    await addFromOutside(dir, outside);
    await waitFor(() => changes.length > 0, "no change after git worktree add");
    await new Promise((done) => setTimeout(done, 1_200));
    expect(changes).toEqual([["p1"]]);
  } finally {
    watcher.dispose();
  }
});

test("the host service marks the scans old, then publishes one project.worktrees_changed with the project id", async () => {
  const { dir, commonDir, outside } = await repo();
  const published: { type: string; data: Record<string, unknown> }[] = [];
  const bus = { publish: async (event: { type: string; data: Record<string, unknown> }) => void published.push(event) } as unknown as Bus;
  const service = new WorktreeWatchService({ tenant: "default", bus: async () => bus }, { watcher: { pollMs: 400 } });
  try {
    service.watch("p1", [commonDir]);
    await addFromOutside(dir, outside);
    await waitFor(() => published.length > 0, "no event after git worktree add");
    expect(published).toHaveLength(1);
    expect(published[0]).toMatchObject({ type: EventType.ProjectWorktreesChanged, data: { project_id: "p1", tenant: "default" } });
  } finally {
    service.dispose();
  }
});

test("a repository nobody asked about for the park time is dropped, and the poll stops", async () => {
  const { commonDir } = await repo();
  const timers: (() => void)[] = [];
  const clock = { at: 0, now: () => clock.at, setTimer: (run: () => void) => (timers.push(run), timers.length), clearTimer: () => undefined };
  const watcher = new WorktreeAdminWatcher({ onChange: () => undefined, clock, watch: () => () => undefined, pollMs: 10, parkMs: 100 });
  watcher.track("p1", commonDir);
  expect(watcher.size).toBe(1);
  clock.at = 500;
  timers.shift()!();
  expect(watcher.size).toBe(0);
  expect(timers).toHaveLength(0);
  watcher.dispose();
});
