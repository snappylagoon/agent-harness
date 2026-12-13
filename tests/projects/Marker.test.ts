import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

import { GitError, normalizePath } from "@agent-harness/plugin-projects/Git";
import { branchOfHead, probeOrMarker, readMarker, remotesOfConfig } from "@agent-harness/plugin-projects/Marker";

// The marker reader: what the `.git` files say when the git executable cannot answer (docs/PROJECTS.md, "The marker reader"). Fixtures are written by
// hand in a temp folder, so no git is needed.

let base = "";
const at = (...parts: string[]): string => join(base, ...parts);
const file = (path: string, text: string): void => {
  mkdirSync(join(path, ".."), { recursive: true });
  writeFileSync(path, text);
};

beforeAll(() => {
  base = realpathSync(mkdtempSync(join(tmpdir(), "ah-marker-")));
  // a plain repo with two remotes, origin second in the file, and an origin/HEAD
  file(at("repo/.git/HEAD"), "ref: refs/heads/feat/x\n");
  file(at("repo/.git/refs/remotes/origin/HEAD"), "ref: refs/remotes/origin/main\n");
  file(at("repo/.git/config"), '[core]\n\tbare = false\n[remote "up"]\n\turl = https://git.internal.example/o/r\n[remote "origin"]\n\turl = git@github.com:acme/web.git\n\tfetch = +refs/heads/*:refs/remotes/origin/*\n');
  // a detached HEAD, no config
  file(at("detached/.git/HEAD"), "0123456789abcdef0123456789abcdef01234567\n");
  // a linked worktree: .git is a file, the gitdir has HEAD and a commondir (relative) to the main .git, whose config has the remote
  file(at("main/.git/HEAD"), "ref: refs/heads/main\n");
  file(at("main/.git/config"), '[remote "origin"]\n\turl = https://gitlab.com/g/s/p.git\n');
  file(at("main/.git/worktrees/side/HEAD"), "ref: refs/heads/side\n");
  file(at("main/.git/worktrees/side/commondir"), "../..\n");
  file(at("side/.git"), `gitdir: ${at("main/.git/worktrees/side").replaceAll("\\", "/")}\n`);
  // a corrupt config, an empty config
  file(at("corrupt/.git/HEAD"), "ref: refs/heads/main\n");
  file(at("corrupt/.git/config"), '[remote "origin"\n url = \n]]]\x00\x01 not a config');
  file(at("empty/.git/HEAD"), "ref: refs/heads/main\n");
  file(at("empty/.git/config"), "");
  // not repos: an empty .git folder, a .git file that points nowhere, a .git file that is not a pointer
  mkdirSync(at("hollow/.git"), { recursive: true });
  file(at("dangling/.git"), "gitdir: ../nowhere\n");
  file(at("garbage/.git"), "hello\n");
});

afterAll(() => rmSync(base, { recursive: true, force: true }));

describe("readMarker", () => {
  test("a plain repo: branch, default branch and remotes (origin first, forge by host)", () => {
    const repo = readMarker(at("repo"))!;
    expect([repo.branch, repo.defaultBranch, repo.linkedWorktree, repo.mainCheckout]).toEqual(["feat/x", "main", false, null]);
    expect(repo.remotes.map((r) => [r.name, r.parsed?.host, r.parsed?.owner, r.parsed?.repo, r.parsed?.forge ?? null])).toEqual([
      ["origin", "github.com", "acme", "web", "github"],
      ["up", "git.internal.example", "o", "r", null],
    ]);
  });

  test("a detached HEAD has no branch", () => {
    expect(readMarker(at("detached"))).toMatchObject({ branch: null, defaultBranch: null, remotes: [] });
  });

  test("a linked worktree follows gitdir and commondir to the main checkout and its config", () => {
    const side = readMarker(at("side"))!;
    expect(side.branch).toBe("side");
    expect(side.linkedWorktree).toBe(true);
    expect(normalizePath(side.mainCheckout!)).toBe(normalizePath(at("main")));
    expect(side.remotes.map((r) => [r.name, r.parsed?.forge])).toEqual([["origin", "gitlab"]]);
  });

  test.each([["corrupt"], ["empty"]])("a %s config gives no remotes and the repo is still read", (name) => {
    expect(readMarker(at(name))).toMatchObject({ branch: "main", remotes: [] });
  });

  test.each([["hollow"], ["dangling"], ["garbage"], ["missing"]])("%s is not a repo", (name) => {
    expect(readMarker(at(name))).toBeNull();
  });
});

describe("the text readers", () => {
  test.each([
    ["ref: refs/heads/main", "main"],
    ["ref: refs/heads/a/b\r\n", "a/b"],
    ["ref: refs/tags/v1", null],
    ["0123456789abcdef0123456789abcdef01234567", null],
    ["", null],
  ])("HEAD %j is branch %j", (head, branch) => {
    expect(branchOfHead(head)).toBe(branch);
  });

  test.each([
    ["a quoted url, a comment and different case", '# c\n[ Remote "o" ]\n  URL = "https://github.com/a/b"\n', [["o", "github"]]],
    ["a credential is dropped from the kept url", '[remote "o"]\nurl = https://tok@github.com/a/b.git\n', [["o", "github"]]],
    ["a remote without a url", '[remote "o"]\nfetch = x\n', []],
    ["a second url of the same remote is ignored", '[remote "o"]\nurl = https://github.com/a/b\nurl = https://gitlab.com/a/b\n', [["o", "github"]]],
    ["a url outside a remote section", '[core]\nurl = https://github.com/a/b\n', []],
  ])("%s", (_name, config, expected) => {
    const remotes = remotesOfConfig(config);
    expect(remotes.map((r) => [r.name, r.parsed?.forge])).toEqual(expected as never);
    expect(remotes.every((r) => !r.url.includes("tok@"))).toBe(true);
  });
});

describe("probeOrMarker with a git that cannot answer", () => {
  const failing = (message: string, timedOut = false) => () => {
    throw new GitError(message, [], timedOut);
  };

  test.each([
    ["git is not on PATH", failing("spawn git ENOENT")],
    ["a timeout", failing("timed out", true)],
    ["dubious ownership", failing("fatal: detected dubious ownership in repository")],
  ])("%s: the repo is read from the files, with a warning", (_name, runGit) => {
    const found = probeOrMarker(at("repo"), { runGit });
    expect(found.via).toBe("marker");
    expect(found.probe).toMatchObject({ kind: "repo", branch: "feat/x" });
    expect(found.warning).toContain("git could not be run");
  });

  test("a subfolder of the repo finds the .git above", () => {
    mkdirSync(at("repo/src/deep"), { recursive: true });
    expect(probeOrMarker(at("repo/src/deep"), { runGit: failing("spawn git ENOENT") }).probe).toMatchObject({ kind: "repo", root: resolve(at("repo")) });
  });

  test("not-repo is final, and a folder with no readable .git stays as the probe said", () => {
    expect(probeOrMarker(at("repo"), { runGit: failing("fatal: not a git repository") })).toMatchObject({ via: "git", probe: { kind: "not-repo" } });
    expect(probeOrMarker(at("hollow"), { runGit: failing("timed out", true) })).toMatchObject({ via: "git", warning: null, probe: { kind: "indeterminate" } });
  });
});
