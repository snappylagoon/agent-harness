import { afterAll, describe, expect, setDefaultTimeout, test } from "bun:test";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import {
  GitError,
  normalizePath,
  ownershipOf,
  parseWorktreeList,
  runGit,
  samePath,
  scanWorktrees,
  WorktreeOwnership,
  worktreeFingerprint,
} from "@agent-harness/plugin-projects";
import type { GitRunner, IWorktreeScan } from "@agent-harness/plugin-projects";

setDefaultTimeout(60_000);

const temp: string[] = [];
const scratch = (): string => {
  const dir = realpathSync.native(mkdtempSync(join(tmpdir(), "wscan-")));
  temp.push(dir);
  return dir;
};
afterAll(() => {
  for (const dir of temp) rmSync(dir, { recursive: true, force: true });
});

const init = (dir: string): string => {
  mkdirSync(dir, { recursive: true });
  runGit(["init", "-q", "-b", "main"], dir);
  runGit(["config", "user.name", "t"], dir);
  runGit(["config", "user.email", "t@t"], dir);
  runGit(["commit", "-q", "--allow-empty", "-m", "first"], dir);
  return dir;
};

const pathsOf = (scan: IWorktreeScan): string[] => scan.entries.map((entry) => entry.path);
const find = (scan: IWorktreeScan, path: string) => scan.entries.find((entry) => samePath(entry.path, path));

describe("parseWorktreeList: every record kind in both forms", () => {
  const NUL = "\0";
  // [name, text, expected path, flags]
  const z = (...fields: string[]): string => fields.join(NUL) + NUL + NUL;
  const cases: readonly [string, string, string, Partial<Record<"bare" | "detached" | "locked" | "prunable", boolean>> & { branch?: string | null }][] = [
    ["-z branch", z("worktree /r", "HEAD abc", "branch refs/heads/main"), "/r", { branch: "main" }],
    ["-z detached", z("worktree /r", "HEAD abc", "detached"), "/r", { detached: true, branch: null }],
    ["-z bare", z("worktree /r.git", "bare"), "/r.git", { bare: true }],
    ["-z locked with a reason", z("worktree /r", "HEAD a", "branch refs/heads/x", "locked in use"), "/r", { locked: true }],
    ["-z prunable with a reason", z("worktree /r", "HEAD a", "detached", "prunable gitdir file points to non-existent location"), "/r", { prunable: true }],
    ["-z spaces and non-ASCII", z("worktree /a b/\u00e9\u00fc \u4e2d", "HEAD a", "detached"), "/a b/\u00e9\u00fc \u4e2d", {}],
    ["-z a newline in the path", z("worktree /a\nb", "HEAD a", "detached"), "/a\nb", {}],
    ["line form spaces and non-ASCII", "worktree /a b/\u00e9\u00fc\nHEAD a\ndetached\n", "/a b/\u00e9\u00fc", {}],
    ["line form CRLF", "worktree C:/a b\r\nHEAD 1\r\nbranch refs/heads/m\r\n", "C:/a b", { branch: "m" }],
    ["line form keeps a trailing space", "worktree /a \nHEAD 1\ndetached\n", "/a ", {}],
  ];
  test.each(cases)("%s", (_name, text, path, flags) => {
    const [entry] = parseWorktreeList(text);
    expect(entry?.path).toBe(path);
    for (const [key, value] of Object.entries(flags)) expect((entry as unknown as Record<string, unknown>)[key]).toBe(value);
  });

  test("-z: two records, and the first is the main worktree", () => {
    const list = parseWorktreeList(z("worktree /r", "HEAD a", "branch refs/heads/main") + z("worktree /w", "HEAD b", "branch refs/heads/x"));
    expect(list.map((entry) => entry.path)).toEqual(["/r", "/w"]);
  });
});

describe("normalizePath: one key function", () => {
  const cases: readonly [string, string, NodeJS.Platform, string][] = [
    ["drive letter case", "C:\\Users\\Ann\\Proj", "win32", "c:/users/ann/proj"],
    ["slashes", "c:/users/ann/proj", "win32", "c:/users/ann/proj"],
    ["trailing separator", "C:\\Users\\Ann\\Proj\\\\", "win32", "c:/users/ann/proj"],
    ["extended prefix", "\\\\?\\C:\\Users\\Ann", "win32", "c:/users/ann"],
    ["POSIX keeps case", "/Home/Ann/Proj/", "linux", "/Home/Ann/Proj"],
  ];
  test.each(cases)("%s", (_name, input, platform, key) => {
    expect(normalizePath(input, platform)).toBe(key);
  });

  test("a link and its target are one folder, a sibling is not", () => {
    const base = scratch();
    mkdirSync(join(base, "real", "sub"), { recursive: true });
    symlinkSync(join(base, "real"), join(base, "link"), process.platform === "win32" ? "junction" : "dir");
    expect(samePath(join(base, "link", "sub"), join(base, "real", "sub"))).toBe(true);
    expect(samePath(join(base, "link"), join(base, "real", "sub"))).toBe(false);
  });
});

describe("scanWorktrees on a real repository", () => {
  const world = (() => {
    const base = scratch();
    const project = join(base, "proj");
    const main = init(join(base, "main-repo"));
    const inside = join(project, "workspaces", "t1", "repo");
    const outside = join(base, "outside", "x");
    const spaced = join(base, "outside", "sp\u00e4ce \u00e9\u00fc");
    const detached = join(base, "outside", "det");
    const locked = join(base, "outside", "locked");
    const gone = join(base, "outside", "gone");
    runGit(["worktree", "add", "-q", "-b", "in", inside], main);
    runGit(["worktree", "add", "-q", "-b", "out", outside], main);
    runGit(["worktree", "add", "-q", "-b", "sp", spaced], main);
    runGit(["worktree", "add", "-q", "--detach", detached], main);
    runGit(["worktree", "add", "-q", "-b", "lk", locked], main);
    runGit(["worktree", "lock", locked], main);
    runGit(["worktree", "add", "-q", "-b", "gn", gone], main);
    rmSync(gone, { recursive: true, force: true });
    return { base, project, main, inside, outside, spaced, detached, locked, gone };
  })();

  test("main, inside, outside, spaced, detached, locked and deleted-by-hand are all listed once", async () => {
    const scan = await scanWorktrees(world.main);
    expect(scan.entries).toHaveLength(7);
    expect(scan.entries[0]).toMatchObject({ main: true, bare: false, branch: "main" });
    expect(scan.entries.filter((entry) => entry.main)).toHaveLength(1);
    expect(find(scan, world.spaced)?.branch).toBe("sp");
    expect(find(scan, world.detached)).toMatchObject({ detached: true, branch: null });
    expect(find(scan, world.locked)?.locked).toBe(true);
    expect(find(scan, world.gone)?.prunable).toBe(true);
  });

  test.each([
    ["the main checkout", () => world.main],
    ["a linked worktree", () => world.outside],
    ["a subfolder of a linked worktree", () => join(world.outside, "sub")],
  ])("starting from %s lists the same worktrees and the same main checkout", async (_name, start) => {
    mkdirSync(start(), { recursive: true });
    const scan = await scanWorktrees(start());
    expect(scan.entries).toHaveLength(7);
    expect(samePath(scan.entries[0]!.path, world.main)).toBe(true);
    expect(scan.entries[0]!.main).toBe(true);
  });

  test("a git that does not say prunable: a folder that is gone is still marked", async () => {
    const quiet: GitRunner = (args, cwd, options) => runGit(args, cwd, options).split("\0").filter((field) => !field.startsWith("prunable")).join("\0");
    expect(find(await scanWorktrees(world.main, { git: quiet }), world.gone)?.prunable).toBe(true);
  });

  test("a git older than 2.36 rejects -z: the line form is read", async () => {
    const old: GitRunner = (args, cwd, options) => {
      if (args.includes("-z")) throw new GitError("git worktree failed: error: unknown switch `z'", [...args]);
      return runGit(args, cwd, options);
    };
    expect((await scanWorktrees(world.main, { git: old })).entries).toHaveLength(7);
  });

  test("a failed list is an error, never an empty list", async () => {
    const broken: GitRunner = (args, cwd, options) => (args[0] === "worktree" ? "" : runGit(args, cwd, options));
    await expect(scanWorktrees(world.main, { git: broken })).rejects.toThrow("no worktrees");
  });

  test.each([
    ["inside workspaces/<name>/<repo>", () => world.inside, WorktreeOwnership.Managed],
    ["outside", () => world.outside, WorktreeOwnership.External],
    ["the main checkout", () => world.main, WorktreeOwnership.External],
  ])("ownership: %s", async (_name, path, expected) => {
    const scan = await scanWorktrees(world.main);
    expect(ownershipOf(find(scan, path())!, join(world.project, "workspaces"))).toBe(expected);
  });

  test("ownership: a project root reached through a link still matches", () => {
    const link = join(world.base, "proj-link");
    symlinkSync(world.project, link, process.platform === "win32" ? "junction" : "dir");
    expect(ownershipOf({ path: world.inside } as never, join(link, "workspaces"))).toBe(WorktreeOwnership.Managed);
  });

  test("ownership: a folder directly in workspaces/ is not a managed worktree", () => {
    expect(ownershipOf({ path: join(world.project, "workspaces", "hand-made") } as never, join(world.project, "workspaces"))).toBe(WorktreeOwnership.External);
  });

  test("the fingerprint is stable, then changes on add, lock and a folder deleted by hand", async () => {
    const repo = init(join(scratch(), "fp"));
    const scan = await scanWorktrees(repo);
    const first = worktreeFingerprint(scan.commonDir);
    expect(worktreeFingerprint(scan.commonDir)).toBe(first);
    const wt = join(scratch(), "w");
    runGit(["worktree", "add", "-q", "-b", "w", wt], repo);
    const added = worktreeFingerprint(scan.commonDir);
    expect(added).not.toBe(first);
    runGit(["worktree", "lock", wt], repo);
    const locked = worktreeFingerprint(scan.commonDir);
    expect(locked).not.toBe(added);
    rmSync(wt, { recursive: true, force: true });
    expect(worktreeFingerprint(scan.commonDir)).not.toBe(locked);
  });
});

describe("scanWorktrees on a bare repository", () => {
  const bare = (() => {
    const base = scratch();
    const source = init(join(base, "source"));
    const dot = join(base, "bare.git");
    runGit(["clone", "-q", "--bare", source, dot]);
    runGit(["worktree", "add", "-q", "-b", "b1", join(base, "bw")], dot);
    // the bare layout: a root with a `.git` file that points to `./.bare`
    const root = join(base, "layout");
    mkdirSync(root);
    runGit(["clone", "-q", "--bare", source, join(root, ".bare")]);
    writeFileSync(join(root, ".git"), "gitdir: ./.bare\n");
    runGit(["worktree", "add", "-q", join(root, "wt"), "main"], root);
    return { base, dot, root };
  })();

  test("bare.git: the bare repository is the main entry and the linked worktree is listed", async () => {
    const scan = await scanWorktrees(bare.dot);
    expect(scan.bare).toBe(true);
    expect(scan.entries[0]).toMatchObject({ main: true, bare: true });
    expect(pathsOf(scan)).toHaveLength(2);
  });

  test("the bare layout root: listed from the folder that holds the .git file", async () => {
    const scan = await scanWorktrees(bare.root);
    expect(scan.bare).toBe(true);
    expect(samePath(scan.commonDir, join(bare.root, ".bare"))).toBe(true);
    expect(find(scan, join(bare.root, "wt"))?.branch).toBe("main");
  });
});
