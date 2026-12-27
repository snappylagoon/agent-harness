import { afterEach, expect, test } from "bun:test";
import { appendFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { GIT_BACKGROUND_QUEUE_CAP, GitError, GitErrorCode, GitPriority, isReadOnlyGit, runGit, runGitAsync, setGitConcurrency, setGitResolver, takeCheckpoint } from "@agent-harness/plugin-projects";

const roots: string[] = [];
afterEach(async () => {
  setGitResolver(null);
  setGitConcurrency(3);
  for (const r of roots.splice(0)) {
    for (let attempt = 0; attempt < 30; attempt += 1) {
      try { rmSync(r, { recursive: true, force: true }); break; } catch (error) { if (attempt === 29) throw error; await Bun.sleep(100); }
    }
  }
});
function repo(): string {
  const root = mkdtempSync(join(tmpdir(), "git-async-")); roots.push(root);
  const dir = join(root, "r"); mkdirSync(dir);
  runGit(["init", "-qb", "main"], dir);
  return dir;
}

test("runGitAsync returns the trimmed output like runGit", async () => {
  const dir = repo();
  expect(await runGitAsync(["rev-parse", "--is-inside-work-tree"], dir)).toBe("true");
  expect(await runGitAsync(["status", "--porcelain"], dir, { raw: true })).toBe("");
});

test("runGitAsync throws GitError with git's message", async () => {
  const dir = repo();
  const error = await runGitAsync(["rev-parse", "nope-ref"], dir).catch((e: unknown) => e);
  expect(error).toBeInstanceOf(GitError);
  expect((error as GitError).timedOut).toBe(false);
});

test("runGitAsync does not block the event loop", async () => {
  const dir = repo();
  let ticks = 0;
  const timer = setInterval(() => { ticks += 1; }, 5);
  await Promise.all([1, 2, 3].map(() => runGitAsync(["status"], dir)));
  clearInterval(timer);
  expect(ticks).toBeGreaterThan(0);
});

test("an abort signal stops the call", async () => {
  const dir = repo();
  const controller = new AbortController();
  const pending = runGitAsync(["status"], dir, { signal: controller.signal });
  controller.abort();
  const error = await pending.catch((e: unknown) => e);
  expect(error).toBeInstanceOf(GitError);
  expect((error as GitError).message).toContain("aborted");
});

test("a slow git is killed at the timeout", async () => {
  const dir = repo();
  const slow = join(dir, "..", "slow.ts");
  writeFileSync(slow, "setTimeout(() => undefined, 60000);");
  const win = process.platform === "win32";
  const wrapper = join(dir, "..", win ? "slow.cmd" : "slow.sh");
  writeFileSync(wrapper, win ? `@"${process.execPath}" "${slow}"\r\n` : `#!/bin/sh\nexec "${process.execPath}" "${slow}"\n`, { mode: 0o755 });
  setGitResolver(() => wrapper);
  const started = performance.now();
  const error = await runGitAsync(["status"], dir, { timeoutMs: 300 }).catch((e: unknown) => e);
  expect(error).toBeInstanceOf(GitError);
  expect((error as GitError).timedOut).toBe(true);
  expect(performance.now() - started).toBeLessThan(5_000);
});

test("the limiter runs at most N children at once", async () => {
  const dir = repo();
  setGitConcurrency(1);
  const order: number[] = [];
  await Promise.all([1, 2, 3].map(async (n) => { await runGitAsync(["status", `--branch=${n}`.replace("=", "")], dir).catch(() => undefined); order.push(n); }));
  expect(order).toEqual([1, 2, 3]);
});

/** A fake git that logs "<args> <GIT_OPTIONAL_LOCKS>" per spawn, then sleeps for the given time and prints "ok". */
function fakeGit(dir: string, sleepMs: number): { readonly log: string; readonly spawns: () => string[] } {
  const log = join(dir, "..", "spawns.log");
  const script = join(dir, "..", "fake.ts");
  writeFileSync(script, `import { appendFileSync } from "node:fs"; appendFileSync(${JSON.stringify(log)}, process.argv.slice(2).join(" ") + " locks=" + (process.env.GIT_OPTIONAL_LOCKS ?? "") + "\\n"); setTimeout(() => { process.stdout.write("ok"); }, ${sleepMs});`);
  const win = process.platform === "win32";
  const wrapper = join(dir, "..", win ? "fake.cmd" : "fake.sh");
  writeFileSync(wrapper, win ? `@"${process.execPath}" "${script}" %*\r\n` : `#!/bin/sh\nexec "${process.execPath}" "${script}" "$@"\n`, { mode: 0o755 });
  writeFileSync(log, "");
  setGitResolver(() => wrapper);
  return { log, spawns: () => readFileSync(log, "utf8").split("\n").filter((line) => line !== "") };
}

test("identical read-only calls in flight share one child", async () => {
  const fake = fakeGit(repo(), 300);
  const results = await Promise.all([1, 2, 3].map(async () => await runGitAsync(["status", "--porcelain"], process.cwd())));
  expect(results).toEqual(["ok", "ok", "ok"]);
  expect(fake.spawns()).toHaveLength(1);
});

test("the same write is never shared", async () => {
  const fake = fakeGit(repo(), 200);
  await Promise.all([1, 2].map(async () => await runGitAsync(["add", "-A"], process.cwd())));
  expect(fake.spawns()).toHaveLength(2);
});

test("a read-only call runs with optional locks off, a write does not", async () => {
  const fake = fakeGit(repo(), 10);
  await runGitAsync(["status"], process.cwd());
  await runGitAsync(["commit", "-m", "x"], process.cwd());
  expect(fake.spawns().map((line) => line.endsWith("locks=0"))).toEqual([true, false]);
});

test.each([
  [["status", "--porcelain"], true],
  [["--no-optional-locks", "status"], true],
  [["--no-optional-locks", "add", "."], false],
  [["-c", "core.quotepath=false", "diff", "--numstat"], true],
  [["config", "--get", "user.name"], true],
  [["worktree", "list", "--porcelain"], true],
  [["branch", "--list", "x"], true],
  [["config", "user.name", "x"], false],
  [["worktree", "add", "p"], false],
  [["branch", "x"], false],
  [["add", "-A"], false],
  [["checkout", "main"], false],
] as const)("%j is read-only: %p", (args, expected) => {
  expect(isReadOnlyGit(args)).toBe(expected);
});

test("a timed-out caller gets its error at once while the slot stays held until the child exits", async () => {
  const dir = repo();
  const fake = fakeGit(dir, 1_500);
  setGitConcurrency(1);
  const started = performance.now();
  const first = await runGitAsync(["add", "a"], process.cwd(), { timeoutMs: 200 }).catch((e: unknown) => e);
  expect((first as GitError).timedOut).toBe(true);
  expect(performance.now() - started).toBeLessThan(1_200);
  const second = runGitAsync(["add", "b"], process.cwd(), { timeoutMs: 5_000 });
  await Bun.sleep(300);
  expect(fake.spawns().filter((line) => line.includes(" add b "))).toHaveLength(0);
  expect(await second).toBe("ok");
  expect(fake.spawns().filter((line) => line.includes(" add b "))).toHaveLength(1);
});

test("a call aborted while queued leaves the queue without running", async () => {
  const fake = fakeGit(repo(), 400);
  setGitConcurrency(1);
  const holder = runGitAsync(["add", "a"], process.cwd());
  const controller = new AbortController();
  const queued = runGitAsync(["add", "b"], process.cwd(), { signal: controller.signal });
  controller.abort();
  expect(((await queued.catch((e: unknown) => e)) as GitError).message).toContain("aborted");
  await holder;
  await Bun.sleep(300);
  expect(fake.spawns().filter((line) => line.includes(" add b "))).toHaveLength(0);
});

test("a background read is refused with a GitError when the background queue is full", async () => {
  fakeGit(repo(), 400);
  setGitConcurrency(1);
  const stop = new AbortController();
  const holder = runGitAsync(["add", "a"], process.cwd());
  const queued = Array.from({ length: GIT_BACKGROUND_QUEUE_CAP }, (_, n) => runGitAsync(["log", `-${n + 1}`], process.cwd(), { priority: GitPriority.Background, signal: stop.signal }).catch(() => undefined));
  const refused = (await runGitAsync(["log", "-99"], process.cwd(), { priority: GitPriority.Background }).catch((e: unknown) => e)) as GitError;
  expect(refused).toBeInstanceOf(GitError);
  expect(refused.code).toBe(GitErrorCode.QueueFull);
  stop.abort();
  await Promise.all(queued);
  await holder;
});

test("a private checkpoint scan admits branch reads and excludes checkout writes", async () => {
  const dir = repo();
  const fake = fakeGit(dir, 650);
  const capture = takeCheckpoint({ repo: dir, sessionId: "s", turnId: "t", run: (args, cwd, options) => {
    if (args[0] === "add") return runGitAsync(args, cwd, options);
    if (args[0] === "rev-parse") return ".git";
    return "";
  } });
  try {
    const until = performance.now() + 3000;
    while (!fake.spawns().length && performance.now() < until) await Bun.sleep(10);
    expect(fake.spawns()[0]).toContain("add -A");
    const branches = runGitAsync(["for-each-ref"], dir, { queueTimeoutMs: 300 });
    const write = runGitAsync(["add", "file"], dir, { queueTimeoutMs: 300 }).catch(e => e);
    const [result, error] = await Promise.all([branches, write]);
    expect(result).toBe("ok");
    expect(error.timedOut).toBe(true);
  } finally { await capture; }
});

test("linked worktree and subfolder writes use the common repository queue", async () => {
  const dir = repo();
  const linked = join(dir, "..", "linked");
  const sub = join(dir, "sub");
  mkdirSync(sub);
  await runGitAsync(["-c", "user.name=fixture", "-c", "user.email=fixture@example.invalid", "commit", "--allow-empty", "-m", "seed"], dir);
  await runGitAsync(["worktree", "add", "--detach", linked], dir);
  const fake = fakeGit(dir, 400);
  const first = runGitAsync(["add", "one"], sub);
  const until = performance.now() + 3000;
  while (!fake.spawns().length && performance.now() < until) await Bun.sleep(10);
  try {
    const error = await runGitAsync(["add", "two"], linked, { queueTimeoutMs: 100 }).catch(e => e);
    expect(error).toBeInstanceOf(GitError);
    expect(error.timedOut).toBe(true);
    expect(fake.spawns()).toHaveLength(1);
  } finally { await first; }
});
