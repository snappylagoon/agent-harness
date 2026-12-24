import { expect, test } from "bun:test";
import { GIT_AGING_MS, GIT_BUDGETS, GitClass, GitPriority, GitQueueFull, GitScheduleAborted, GitScheduler, classifyGit } from "@agent-harness/plugin-projects";
import type { IGitRequest } from "@agent-harness/plugin-projects";

const read = (priority: GitPriority, cls: GitClass = GitClass.General): IGitRequest => ({ cls, priority, write: false });

function world(options: ConstructorParameters<typeof GitScheduler>[0] = {}) {
  const clock = { at: 0 };
  const scheduler = new GitScheduler({ now: () => clock.at, ...options });
  const started: string[] = [];
  const releases = new Map<string, () => void>();
  const ask = (name: string, request: IGitRequest, signal?: AbortSignal): Promise<void> =>
    scheduler.schedule(request, signal).then((release) => {
      started.push(name);
      releases.set(name, release);
    });
  return { clock, scheduler, started, releases, ask };
}

/** Lets the promise callbacks run. */
const tick = async (): Promise<void> => { await Promise.resolve(); await Promise.resolve(); };

test("interactive goes before normal before background", async () => {
  const w = world({ budgets: { general: 1 } });
  void w.ask("hold", read(GitPriority.Normal));
  void w.ask("bg", read(GitPriority.Background));
  void w.ask("normal", read(GitPriority.Normal));
  void w.ask("ui", read(GitPriority.Interactive));
  await tick();
  for (const name of ["hold", "ui", "normal", "bg"]) { w.releases.get(name)!(); await tick(); }
  expect(w.started).toEqual(["hold", "ui", "normal", "bg"]);
});

test("equal rank is first in, first out", async () => {
  const w = world({ budgets: { general: 1 } });
  void w.ask("hold", read(GitPriority.Normal));
  for (const name of ["a", "b", "c"]) void w.ask(name, read(GitPriority.Normal));
  await tick();
  for (const name of ["hold", "a", "b"]) { w.releases.get(name)!(); await tick(); }
  expect(w.started).toEqual(["hold", "a", "b", "c"]);
});

test.each([
  [GIT_AGING_MS - 1, "normal"],
  [GIT_AGING_MS, "bg"],
  [GIT_AGING_MS * 2, "bg"],
] as const)("a background request that waited %d ms against a fresh normal one: %s first", async (waited, first) => {
  const w = world({ budgets: { general: 1 } });
  void w.ask("hold", read(GitPriority.Normal));
  void w.ask("bg", read(GitPriority.Background));
  await tick();
  w.clock.at = waited;
  void w.ask("normal", read(GitPriority.Normal));
  w.releases.get("hold")!();
  await tick();
  expect(w.started[1]).toBe(first);
});

test("a background request that waited 30 s also outranks a fresh interactive one", async () => {
  const w = world({ budgets: { general: 1 }, reserve: 0 });
  void w.ask("hold", read(GitPriority.Normal));
  void w.ask("bg", read(GitPriority.Background));
  await tick();
  w.clock.at = GIT_AGING_MS * 2;
  void w.ask("ui", read(GitPriority.Interactive));
  w.releases.get("hold")!();
  await tick();
  expect(w.started[1]).toBe("bg");
});

test("the reserve slot is for interactive work only", async () => {
  const w = world({ budgets: { general: 1 }, reserve: 1 });
  void w.ask("hold", read(GitPriority.Normal));
  void w.ask("normal", read(GitPriority.Normal));
  void w.ask("bg", read(GitPriority.Background));
  await tick();
  expect(w.started).toEqual(["hold"]);
  void w.ask("ui", read(GitPriority.Interactive));
  await tick();
  expect(w.started).toEqual(["hold", "ui"]);
});

test("aged work never takes the reserve slot", async () => {
  const w = world({ budgets: { general: 1 }, reserve: 1 });
  void w.ask("hold", read(GitPriority.Normal));
  void w.ask("old", read(GitPriority.Background));
  await tick();
  w.clock.at = GIT_AGING_MS * 10;
  void w.ask("other", read(GitPriority.Normal));
  await tick();
  expect(w.started).toEqual(["hold"]);
});

test.each(Object.values(GitClass).map((cls) => [cls, GIT_BUDGETS[cls]] as const))("class %s runs at most %d at once", async (cls, budget) => {
  const w = world();
  for (let n = 0; n < budget + 3; n += 1) void w.ask(`r${n}`, read(GitPriority.Normal, cls));
  await tick();
  expect(w.started).toHaveLength(budget);
  expect(w.scheduler.running(cls)).toBe(budget);
});

test("a full class does not block another class", async () => {
  const w = world({ budgets: { network: 1 } });
  void w.ask("n1", read(GitPriority.Normal, GitClass.Network));
  void w.ask("n2", read(GitPriority.Normal, GitClass.Network));
  void w.ask("g", read(GitPriority.Normal));
  await tick();
  expect(w.started).toEqual(["n1", "g"]);
});

test("a slot is freed only by release, and a second release does nothing", async () => {
  const w = world({ budgets: { general: 1 } });
  void w.ask("a", read(GitPriority.Normal));
  void w.ask("b", read(GitPriority.Normal));
  void w.ask("c", read(GitPriority.Normal));
  await tick();
  expect(w.started).toEqual(["a"]);
  w.releases.get("a")!();
  w.releases.get("a")!();
  await tick();
  expect(w.started).toEqual(["a", "b"]);
});

test("a full queue rejects a new background read", async () => {
  const w = world({ budgets: { general: 1 }, backgroundCap: 2 });
  void w.ask("hold", read(GitPriority.Normal));
  void w.ask("b1", read(GitPriority.Background));
  void w.ask("b2", read(GitPriority.Background));
  await tick();
  expect(await w.ask("b3", read(GitPriority.Background)).catch((e: unknown) => e)).toBeInstanceOf(GitQueueFull);
  expect(w.scheduler.depth()).toBe(2);
});

test.each([
  ["interactive", { cls: GitClass.General, priority: GitPriority.Interactive, write: false }],
  ["normal", { cls: GitClass.General, priority: GitPriority.Normal, write: false }],
  ["background write", { cls: GitClass.General, priority: GitPriority.Background, write: true }],
] as const)("a full queue never drops a %s request", async (_name, request) => {
  const w = world({ budgets: { general: 1 }, backgroundCap: 1, reserve: 0 });
  void w.ask("hold", read(GitPriority.Normal));
  void w.ask("b1", read(GitPriority.Background));
  void w.ask("x", request);
  await tick();
  expect(w.scheduler.depth()).toBe(2);
});

test("an aborted request leaves the queue and never runs", async () => {
  const w = world({ budgets: { general: 1 } });
  void w.ask("hold", read(GitPriority.Normal));
  const controller = new AbortController();
  const queued = w.ask("x", read(GitPriority.Normal), controller.signal).catch((e: unknown) => e);
  await tick();
  controller.abort();
  expect(await queued).toBeInstanceOf(GitScheduleAborted);
  expect(w.scheduler.depth()).toBe(0);
  w.releases.get("hold")!();
  await tick();
  expect(w.started).toEqual(["hold"]);
});

test.each([
  [["status"], "general"],
  [["-c", "core.quotepath=false", "diff"], "general"],
  [["fetch", "origin"], "network"],
  [["-c", "a=b", "push"], "network"],
  [["pull"], "network"],
  [["clone", "u"], "network"],
  [["ls-remote", "u"], "network"],
  [["remote", "update"], "network"],
  [["remote", "-v"], "general"],
  [["checkout", "x"], "checkout"],
  [["switch", "x"], "checkout"],
  [["restore", "f"], "checkout"],
  [["reset", "--hard"], "checkout"],
  [["worktree", "add", "p"], "checkout"],
  [["worktree", "remove", "p"], "checkout"],
  [["worktree", "list"], "general"],
  [["merge", "x"], "checkout"],
  [["rebase", "x"], "checkout"],
  [["stash"], "checkout"],
  [["commit", "-m", "x"], "general"],
  [[], "general"],
] as const)("%j is class %s", (args, cls) => {
  expect(classifyGit(args)).toBe(cls);
});

test("evidence: an interactive call behind 40 background reads (flat limit 3 against the scheduler)", async () => {
  const waitedIn = async (scheduler: GitScheduler, limitPriority: boolean): Promise<number> => {
    const releases: (() => void)[] = [];
    let ahead = 0;
    for (let n = 0; n < 40; n += 1) void scheduler.schedule(read(limitPriority ? GitPriority.Background : GitPriority.Normal)).then((r) => { releases.push(r); ahead += 1; });
    await tick();
    let served = 0;
    let position = 0;
    const ui = scheduler.schedule(read(limitPriority ? GitPriority.Interactive : GitPriority.Normal)).then((r) => { served = ahead; r(); });
    await tick();
    // free slots one by one until the interactive call is served; count the completions it needed
    while (served === 0 && releases.length > position) { releases[position]!(); position += 1; await tick(); }
    await ui;
    return position;
  };
  const flat = await waitedIn(new GitScheduler({ budgets: { general: 3 }, reserve: 0, backgroundCap: 100 }), false);
  const tiered = await waitedIn(new GitScheduler({ budgets: { general: 3 }, reserve: 0, backgroundCap: 100 }), true);
  console.log(`c3 evidence: interactive call waited for ${flat} completions with the flat FIFO limit 3, ${tiered} with tiers`);
  expect(flat).toBeGreaterThanOrEqual(38);
  expect(tiered).toBe(1);
});
