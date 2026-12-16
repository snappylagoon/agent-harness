// Observed with Bun on Windows: lstatSync() of an NTFS junction reports
// isSymbolicLink() true and isDirectory() false, and realpathSync() gives the
// source. So lstat is enough to detect a junction (Worktrees.ts linkTarget is fine).
import { afterEach, describe, expect, test } from "bun:test";
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import {
  WORKTREE_INCLUDE_FILE,
  WORKTREE_INCLUDE_MAX_BYTES,
  WORKTREE_INCLUDE_MAX_ENTRIES,
  copyWorktreeInclude,
  linkSharedDirectories,
  parseWorktreeInclude,
  runGit,
} from "@agent-harness/plugin-projects";

const temp: string[] = [];
const scratch = (): string => {
  const dir = mkdtempSync(join(tmpdir(), "wi-"));
  temp.push(dir);
  return dir;
};
afterEach(() => {
  for (const dir of temp.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function repoWith(include: string, files: Record<string, string>): { repo: string; dest: string } {
  const root = scratch();
  const repo = join(root, "repo");
  const dest = join(root, "dest");
  mkdirSync(repo);
  mkdirSync(dest);
  runGit(["init", "-q", "-b", "main"], repo);
  writeFileSync(join(repo, ".gitignore"), ".env\nnode_modules/\ncache/\nbig/\n");
  writeFileSync(join(repo, WORKTREE_INCLUDE_FILE), include);
  for (const [name, text] of Object.entries(files)) {
    mkdirSync(join(repo, name, ".."), { recursive: true });
    writeFileSync(join(repo, name), text);
  }
  return { repo, dest };
}

describe("parseWorktreeInclude", () => {
  const cases: readonly [string, string, string[], number][] = [
    ["literal", ".env", [".env"], 0],
    ["comment and blank", "# c\n\n  \n.env", [".env"], 0],
    ["crlf and trailing slash", "cache/\r\n.env\r\n", ["cache", ".env"], 0],
    ["glob", "*.env", [], 1],
    ["negation", "!.env", [], 1],
    ["dotdot", "a/../../x", [], 1],
    ["absolute", "/etc/passwd", [], 1],
    ["backslash absolute", "\\etc", [], 1],
    ["drive letter", "C:\\x", [], 1],
    ["duplicate", ".env\n.env", [".env"], 0],
  ];
  test.each(cases)("%s", (_name, text, entries, warnings) => {
    const parsed = parseWorktreeInclude(text);
    expect(parsed.entries).toEqual(entries);
    expect(parsed.warnings).toHaveLength(warnings);
  });

  test("stops at the entry cap with one warning", () => {
    const text = Array.from({ length: WORKTREE_INCLUDE_MAX_ENTRIES + 5 }, (_, i) => `f${i}`).join("\n");
    const parsed = parseWorktreeInclude(text);
    expect(parsed.entries).toHaveLength(WORKTREE_INCLUDE_MAX_ENTRIES);
    expect(parsed.warnings).toHaveLength(1);
  });
});

describe("copyWorktreeInclude", () => {
  test("copies a ignored file and a directory", () => {
    const { repo, dest } = repoWith(".env\ncache/", { ".env": "A=1", "cache/x/y.txt": "y" });
    const result = copyWorktreeInclude(repo, dest, runGit);
    expect(result.warnings).toEqual([]);
    expect(readFileSync(join(dest, ".env"), "utf8")).toBe("A=1");
    expect(readFileSync(join(dest, "cache", "x", "y.txt"), "utf8")).toBe("y");
  });

  test("no include file gives an empty result", () => {
    const { repo, dest } = repoWith("", {});
    rmSync(join(repo, WORKTREE_INCLUDE_FILE));
    expect(copyWorktreeInclude(repo, dest, runGit)).toEqual({ copied: [], warnings: [] });
  });

  const skipped: readonly [string, string, Record<string, string>, string][] = [
    ["not ignored", "src.txt", { "src.txt": "s" }, "not gitignored"],
    ["missing", ".env", {}, "does not exist"],
    ["glob", "*.env", { ".env": "A" }, "refused"],
    ["outside", "../x", {}, "refused"],
  ];
  test.each(skipped)("%s is skipped with a warning", (_name, include, files, text) => {
    const { repo, dest } = repoWith(include, files);
    const result = copyWorktreeInclude(repo, dest, runGit);
    expect(result.copied).toEqual([]);
    expect(result.warnings.join("\n")).toContain(text);
  });

  test("does not overwrite an existing destination file", () => {
    const { repo, dest } = repoWith(".env", { ".env": "new" });
    writeFileSync(join(dest, ".env"), "old");
    copyWorktreeInclude(repo, dest, runGit);
    expect(readFileSync(join(dest, ".env"), "utf8")).toBe("old");
  });

  test("a file over the size cap copies nothing", () => {
    const { repo, dest } = repoWith(".env\n" + "#".repeat(WORKTREE_INCLUDE_MAX_BYTES), { ".env": "A" });
    const result = copyWorktreeInclude(repo, dest, runGit);
    expect(result.copied).toEqual([]);
    expect(result.warnings).toHaveLength(1);
    expect(existsSync(join(dest, ".env"))).toBe(false);
  });

  const budgets: readonly [string, { maxBytes?: number; maxFiles?: number }][] = [
    ["files", { maxFiles: 2 }],
    ["bytes", { maxBytes: 2 }],
  ];
  test.each(budgets)("the %s budget stops the copy with one warning", (_name, options) => {
    const { repo, dest } = repoWith("big/", { "big/a": "1", "big/b": "1", "big/c": "1" });
    const result = copyWorktreeInclude(repo, dest, runGit, options);
    expect(result.copied).toHaveLength(2);
    expect(result.warnings).toHaveLength(1);
    expect(result.warnings[0]).toContain("copy budget reached after 2 files");
  });
});

describe("linkSharedDirectories", () => {
  test("links an ignored directory to its source", () => {
    const { repo, dest } = repoWith("", { "node_modules/p/i.js": "x" });
    const result = linkSharedDirectories(repo, dest, ["node_modules"], runGit);
    expect(result).toEqual({ linked: ["node_modules"], warnings: [] });
    const link = join(dest, "node_modules");
    // Junction on win32, symlink elsewhere: lstat reports a link on both.
    expect(lstatSync(link).isSymbolicLink()).toBe(true);
    expect(realpathSync(link)).toBe(realpathSync(join(repo, "node_modules")));
    expect(readFileSync(join(link, "p", "i.js"), "utf8")).toBe("x");
  });

  const refused: readonly [string, string, string][] = [
    ["glob", "node_*", "refused"],
    ["dotdot", "../x", "refused"],
    ["absolute", "/tmp", "refused"],
    ["missing", "cache", "does not exist"],
    ["not ignored", "src", "not gitignored"],
  ];
  test.each(refused)("%s gives a warning", (_name, dir, text) => {
    const { repo, dest } = repoWith("", { "src/a.ts": "a" });
    const result = linkSharedDirectories(repo, dest, [dir], runGit);
    expect(result.linked).toEqual([]);
    expect(result.warnings.join("\n")).toContain(text);
  });

  test("an existing destination is skipped", () => {
    const { repo, dest } = repoWith("", { "node_modules/a": "a" });
    mkdirSync(join(dest, "node_modules"));
    const result = linkSharedDirectories(repo, dest, ["node_modules"], runGit);
    expect(result.linked).toEqual([]);
    expect(result.warnings[0]).toContain("already exists");
  });

  test("a failing link is a warning, not a throw", () => {
    const { repo, dest } = repoWith("", { "cache/a/b": "b" });
    // The parent of the link is a file, so creating it fails.
    writeFileSync(join(dest, "cache"), "file");
    rmSync(join(dest, "cache"));
    writeFileSync(join(dest, "blocker"), "file");
    const result = linkSharedDirectories(repo, join(dest, "blocker"), ["cache"], runGit);
    expect(result.linked).toEqual([]);
    expect(result.warnings).toHaveLength(1);
  });
});
