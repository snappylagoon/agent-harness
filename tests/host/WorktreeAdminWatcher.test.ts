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

function fakeClock() {
  let time = 0;
  let nextId = 1;
  const timers = new Map<number, { at: number; run: () => void }>();
  return {
    now: () => time,
    setTimer: (run: () => void, ms: number) => (timers.set(nextId, { at: time + ms, run }), nextId++),
    clearTimer: (handle: unknown) => void timers.delete(handle as number),
    advance(ms: number): void {
      const end = time + ms;
      for (;;) {
        const due = [...timers.entries()].filter(([, timer]) => timer.at <= end).sort((a, b) => a[1].at - b[1].at)[0];
        if (due === undefined) break;
        timers.delete(due[0]);
        time = due[1].at;
        due[1].run();
      }
      time = end;
    },
  };
}

test("the safety poll doubles its wait while nothing changes, up to the cap", async () => {
  const { commonDir } = await repo();
  const clock = fakeClock();
  const polls: number[] = [];
  const watcher = new WorktreeAdminWatcher({ onChange: () => undefined, clock, watch: () => () => undefined, pollMs: 1_000, pollCapMs: 4_000, fingerprint: () => (polls.push(clock.now()), "same") });
  watcher.track("p1", commonDir);
  polls.length = 0;
  clock.advance(20_000);
  expect(polls).toEqual([1_000, 3_000, 7_000, 11_000, 15_000, 19_000]);
  watcher.dispose();
});

test("a change, or a new track call, resets the safety poll to the base wait", async () => {
  const { commonDir } = await repo();
  const clock = fakeClock();
  const polls: number[] = [];
  let print = "a";
  const watcher = new WorktreeAdminWatcher({ onChange: () => undefined, clock, watch: () => () => undefined, pollMs: 1_000, pollCapMs: 8_000, fingerprint: () => (polls.push(clock.now()), print) });
  watcher.track("p1", commonDir);
  clock.advance(3_000);
  print = "b";
  clock.advance(4_000);
  polls.length = 0;
  clock.advance(1_000);
  expect(polls).toEqual([8_000]);
  watcher.track("p1", commonDir);
  polls.length = 0;
  clock.advance(1_000);
  expect(polls).toEqual([9_000]);
  watcher.dispose();
});

test("a burst of worktree changes for one project publishes one event per window", async () => {
  const { commonDir } = await repo();
  const clock = fakeClock();
  let count = 0;
  const published: unknown[] = [];
  const bus = { publish: async (event: unknown) => void published.push(event) } as unknown as Bus;
  const service = new WorktreeWatchService({ tenant: "default", bus: async () => bus }, { clock, windowMs: 500, watcher: { clock, watch: () => () => undefined, pollMs: 100, fingerprint: () => String(count++) } });
  service.watch("p1", [commonDir]);
  clock.advance(450);
  await new Promise((done) => setTimeout(done, 20));
  expect(published).toHaveLength(0);
  clock.advance(150);
  await new Promise((done) => setTimeout(done, 20));
  expect(published).toHaveLength(1);
  service.dispose();
});
