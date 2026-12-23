import { afterEach, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { addWorktree, invalidateTrustedConfig, prepareTrustedWorktreeGit, runGit, trustedWorktreeGit, TRUSTED_CONFIG_TTL_MS } from "@agent-harness/plugin-projects";
import type { GitRunner } from "@agent-harness/plugin-projects";

const roots: string[] = [];
afterEach(() => { for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true }); });
function fixture() {
  const root = mkdtempSync(join(tmpdir(), "trusted-git-callback-")); roots.push(root);
  const repo = join(root, "repo"); mkdirSync(repo);
  runGit(["init", "-qb", "main"], repo, { timeoutMs: 5000 });
  runGit(["config", "user.name", "synthetic"], repo); runGit(["config", "user.email", "synthetic@example.test"], repo);
  writeFileSync(join(repo, ".gitattributes"), "artifact.txt filter=fixture\n");
  writeFileSync(join(repo, "artifact.txt"), "committed blob\n");
  runGit(["add", "."], repo); runGit(["commit", "-qm", "fixture"], repo);
  const sentinel = join(root, "callback-executed"); const script = join(root, "callback.ts");
  writeFileSync(script, `import {writeFileSync,readFileSync} from "node:fs";writeFileSync(${JSON.stringify(sentinel)},"executed");process.stdout.write(readFileSync(0));`);
  const command = `"${process.execPath.replaceAll("\\", "/")}" --no-env-file "${script.replaceAll("\\", "/")}"`;
  return { root, repo, sentinel, command };
}

test.each(["smudge", "clean", "process"])("trusted preparation refuses local %s filters before checkout/status", async (kind) => {
  const f = fixture(); runGit(["config", `filter.fixture.${kind}`, f.command], f.repo);
  runGit(["config", "filter.fixture.required", "true"], f.repo);
  const config = readFileSync(join(f.repo, ".git", "config"));
  const git = trustedWorktreeGit();
  await expect(addWorktree(f.repo, join(f.root, "worktree"), "candidate", undefined, git)).rejects.toThrow("refused configuration");
  expect(existsSync(f.sentinel)).toBe(false); expect(existsSync(join(f.root, "worktree"))).toBe(false);
  expect(readFileSync(join(f.repo, ".git", "config"))).toEqual(config);
}, 20_000);

test("repository includes cannot hide executable filter configuration", async () => {
  const f = fixture(); const included = join(f.root, "included.config");
  writeFileSync(included, `[filter "fixture"]\n smudge = ${f.command.replaceAll("\\", "\\\\").replaceAll('"', '\\"')}\n`);
  runGit(["config", "include.path", included], f.repo);
  expect(() => trustedWorktreeGit()(["status", "--porcelain"], f.repo)).toThrow("refused configuration");
  expect(existsSync(f.sentinel)).toBe(false);
}, 20_000);

test("real fsmonitor callback executes ordinarily but never in trusted status or worktree creation", async () => {
  const f = fixture();
  runGit(["config", "core.fsmonitor", f.command], f.repo);
  runGit(["status", "--porcelain"], f.repo, { timeoutMs: 5000 });
  expect(existsSync(f.sentinel)).toBe(true); rmSync(f.sentinel);
  const git = trustedWorktreeGit(); const head = git(["rev-parse", "HEAD"], f.repo);
  expect(git(["status", "--porcelain"], f.repo)).toBe("");
  const dest = join(f.root, "worktree"); await addWorktree(f.repo, dest, "candidate", head, git);
  expect(existsSync(f.sentinel)).toBe(false);
  expect(git(["rev-parse", "HEAD"], f.repo)).toBe(head);
  expect(readFileSync(join(dest, "artifact.txt"), "utf8")).toBe("committed blob\n");
}, 20_000);

test.each(["GLOBAL", "SYSTEM"])("%s config and templates are not inherited; raw committed blobs remain exact", async (scope) => {
  const f = fixture(); const global = join(f.root, "global.config"), template = join(f.root, "templates"); mkdirSync(template);
  writeFileSync(join(template, "unexpected-template-file"), "synthetic template");
  runGit(["config", "--file", global, "filter.fixture.smudge", f.command], f.repo);
  runGit(["config", "--file", global, "init.templateDir", template], f.repo);
  runGit(["config", "init.templateDir", template], f.repo);
  const oldGlobal = process.env.GIT_CONFIG_GLOBAL, oldSystem = process.env.GIT_CONFIG_SYSTEM, oldNoSystem = process.env.GIT_CONFIG_NOSYSTEM;
  process.env.GIT_CONFIG_GLOBAL = scope === "GLOBAL" ? global : (process.platform === "win32" ? "NUL" : "/dev/null");
  process.env.GIT_CONFIG_SYSTEM = scope === "SYSTEM" ? global : (process.platform === "win32" ? "NUL" : "/dev/null");
  delete process.env.GIT_CONFIG_NOSYSTEM;
  try {
    expect(runGit(["config", "--get", "filter.fixture.smudge"], f.repo)).toBe(f.command);
    const git = trustedWorktreeGit(); const dest = join(f.root, "worktree");
    await addWorktree(f.repo, dest, "candidate", git(["rev-parse", "HEAD"], f.repo), git);
    expect(existsSync(f.sentinel)).toBe(false);
    expect(readFileSync(join(dest, "artifact.txt"), "utf8")).toBe("committed blob\n");
    const gitdir = git(["rev-parse", "--path-format=absolute", "--git-dir"], dest);
    expect(existsSync(join(gitdir, "unexpected-template-file"))).toBe(false);
  } finally {
    for (const [name, value] of [["GIT_CONFIG_GLOBAL", oldGlobal], ["GIT_CONFIG_SYSTEM", oldSystem], ["GIT_CONFIG_NOSYSTEM", oldNoSystem]] as const) {
      if (value === undefined) delete process.env[name]; else process.env[name] = value;
    }
  }
}, 20_000);

describe("trusted config check cache", () => {
  const spawns = (calls: string[][]): GitRunner => (args) => { calls.push([...args]); return ""; };
  const listings = (calls: string[][]): number => calls.filter((args) => args.includes("--list")).length;

  test("one config listing serves calls inside the TTL, a new one runs after it", async () => {
    invalidateTrustedConfig();
    const calls: string[][] = []; const run = spawns(calls); let now = 1_000;
    for (const at of [0, 1_000, TRUSTED_CONFIG_TTL_MS - 1]) prepareTrustedWorktreeGit(["status"], "/cache/a", run, () => now + at);
    expect(listings(calls)).toBe(1);
    prepareTrustedWorktreeGit(["status"], "/cache/a", run, () => now + TRUSTED_CONFIG_TTL_MS + 1);
    expect(listings(calls)).toBe(2);
  });

  test("each folder has its own check", () => {
    invalidateTrustedConfig();
    const calls: string[][] = []; const run = spawns(calls);
    prepareTrustedWorktreeGit(["status"], "/cache/a", run); prepareTrustedWorktreeGit(["status"], "/cache/b", run);
    expect(listings(calls)).toBe(2);
  });

  test.each([
    [["config", "filter.x.smudge", "cmd"], 2],
    [["config", "--unset", "filter.x.smudge"], 2],
    [["config", "--get", "user.name"], 1],
    [["status"], 1],
  ] as const)("git %j makes %d config listings in total after the call and a second call", (args, listed) => {
    invalidateTrustedConfig();
    const calls: string[][] = []; const git = trustedWorktreeGit(spawns(calls));
    git(args, "/cache/w"); git(["status"], "/cache/w");
    expect(listings(calls)).toBe(listed);
  });
});
