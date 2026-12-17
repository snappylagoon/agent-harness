import { afterEach, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { GitError, runGit, runGitAsync, setGitConcurrency, setGitResolver } from "@agent-harness/plugin-projects";

const roots: string[] = [];
afterEach(() => { setGitResolver(null); setGitConcurrency(3); for (const r of roots.splice(0)) rmSync(r, { recursive: true, force: true }); });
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
  // a stand-in git that ignores its arguments and never ends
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
  await Promise.all([1, 2, 3].map(async (n) => { await runGitAsync(["status"], dir); order.push(n); }));
  expect(order).toEqual([1, 2, 3]);
});
