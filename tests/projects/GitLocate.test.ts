import { afterAll, afterEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import {
  GIT_NOT_FOUND_TEXT,
  GIT_TIMED_OUT_TEXT,
  GitError,
  GitErrorCode,
  locateGit,
  probeOrMarker,
  resetGitBackoff,
  runGit,
  scanWorktrees,
  setGitResolver,
} from "@agent-harness/plugin-projects";

setDefaultTimeout(60_000);

afterEach(() => {
  setGitResolver(null);
  resetGitBackoff();
});

describe("locateGit", () => {
  const PF = "C:\\Program Files\\Git\\cmd\\git.exe";
  const none = (): null => null;
  // [name, options, expected]
  const cases: readonly [string, Parameters<typeof locateGit>[0], string | null][] = [
    ["a PATH hit wins", { env: { PATH: "x" }, platform: "win32", which: () => "C:\\bin\\git.exe", exists: () => true }, "C:\\bin\\git.exe"],
    ["PATH empty, Program Files hit", { env: { ProgramFiles: "C:\\Program Files" }, platform: "win32", which: none, exists: (p) => p === PF }, PF],
    ["the PATH is read from Path too", { env: { Path: "C:\\x" }, platform: "win32", which: (_n, p) => (p === "C:\\x" ? "C:\\x\\git.exe" : null), exists: () => false }, "C:\\x\\git.exe"],
    ["the registry PATH is the last step", { env: {}, platform: "win32", which: none, exists: (p) => p === "D:\\tools\\git.exe", registryPath: () => ["D:\\tools"] }, "D:\\tools\\git.exe"],
    ["nothing found", { env: {}, platform: "win32", which: none, exists: () => false, registryPath: () => [] }, null],
    ["other platform, usual folder", { env: {}, platform: "linux", which: none, exists: (p) => p === "/usr/local/bin/git" }, "/usr/local/bin/git"],
    ["other platform, nothing", { env: {}, platform: "linux", which: none, exists: () => false }, null],
  ];
  test.each(cases)("%s", (_name, options, expected) => {
    expect(locateGit(options)).toBe(expected);
  });
});

describe("a git that is not there", () => {
  const dir = realpathSync.native(mkdtempSync(join(tmpdir(), "gnf-")));
  mkdirSync(join(dir, "r", ".git"), { recursive: true });
  writeFileSync(join(dir, "r", ".git", "HEAD"), "ref: refs/heads/main\n");

  test("runGit throws a typed git_not_found error, not a timeout", () => {
    setGitResolver(() => null);
    try {
      runGit(["status"], dir);
      throw new Error("no throw");
    } catch (error) {
      expect(error).toBeInstanceOf(GitError);
      expect(error).toMatchObject({ code: GitErrorCode.NotFound, timedOut: false });
    }
  });

  // [name, error, text]
  const wording: readonly [string, GitError, string][] = [
    ["not found", new GitError("git: not found", [], false, GitErrorCode.NotFound), GIT_NOT_FOUND_TEXT],
    ["timed out", new GitError("git: timed out", [], true), GIT_TIMED_OUT_TEXT],
  ];
  test.each(wording)("the marker warning says %s apart", (_name, error, text) => {
    const found = probeOrMarker(join(dir, "r"), { runGit: () => { throw error; } });
    expect(found.warning).toBe(`git could not be run: ${text}`);
  });

  test("the scan reads the worktrees from the files, and says why", async () => {
    setGitResolver(() => null);
    const scan = await scanWorktrees(join(dir, "r"), { exists: async () => true });
    expect(scan).toMatchObject({ source: "files", gitProblem: "git not found" });
    expect(scan.entries.length).toBe(1);
  });

  test("with git there, the scan source is git", async () => {
    const scan = await scanWorktrees(process.cwd());
    expect(scan.source).toBe("git");
  });

  afterAll(() => rmSync(dir, { recursive: true, force: true }));
});
