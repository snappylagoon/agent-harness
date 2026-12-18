import { afterEach, expect, test } from "bun:test";
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { GitError, setGitResolver } from "@agent-harness/plugin-projects";
import { GitLane, runGitAsync, setGitConcurrency, setGitLaneConcurrency } from "@agent-harness/plugin-projects/GitAsync";

const roots: string[] = [];
afterEach(() => {
  setGitResolver(null);
  setGitConcurrency(3);
  setGitLaneConcurrency(1);
  for (const r of roots.splice(0)) rmSync(r, { recursive: true, force: true });
});

/** A fake git: `sleep` args wait that many ms, then it prints the first argument. */
function fakeGit(): string {
  const dir = mkdtempSync(join(tmpdir(), "gitlane-"));
  roots.push(dir);
  const script = join(dir, "fake.js");
  writeFileSync(script, `const ms = Number(process.argv[3] ?? 0); setTimeout(() => { console.log(process.argv[2]); }, ms);\n`);
  const win = process.platform === "win32";
  const wrapper = join(dir, win ? "git.cmd" : "git");
  writeFileSync(wrapper, win ? `@"${process.execPath}" "${script}" %*\r\n` : `#!/bin/sh\nexec "${process.execPath}" "${script}" "$@"\n`);
  if (!win) chmodSync(wrapper, 0o755);
  return wrapper;
}

const timed = async <T>(work: Promise<T>): Promise<number> => {
  const at = performance.now();
  await work;
  return performance.now() - at;
};

test("a slow snapshot lane call does not delay a default lane call", async () => {
  setGitResolver(() => fakeGit());
  const slow = runGitAsync(["a", "700"], undefined, { lane: GitLane.Snapshot });
  const fast = await timed(runGitAsync(["b", "0"], undefined, { lane: GitLane.Default }));
  expect(fast).toBeLessThan(600);
  await slow;
});

test("two snapshot lane calls run one at a time", async () => {
  setGitResolver(() => fakeGit());
  const ends: string[] = [];
  const call = async (name: string): Promise<void> => {
    await runGitAsync([name, "300"], undefined, { lane: GitLane.Snapshot });
    ends.push(name);
  };
  const total = await timed(Promise.all([call("one"), call("two")]));
  expect(ends).toEqual(["one", "two"]);
  expect(total).toBeGreaterThanOrEqual(580);
});

test("a call that waits longer than queueTimeoutMs rejects with a timed out GitError", async () => {
  setGitResolver(() => fakeGit());
  const first = runGitAsync(["a", "800"], undefined, { lane: GitLane.Snapshot });
  const error = await runGitAsync(["b", "0"], undefined, { lane: GitLane.Snapshot, queueTimeoutMs: 100 }).catch((e: unknown) => e);
  expect(error).toBeInstanceOf(GitError);
  expect((error as GitError).timedOut).toBe(true);
  await first;
});
