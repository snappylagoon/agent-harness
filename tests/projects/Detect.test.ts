import { afterAll, afterEach, beforeAll, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { bootHarness, detectProjectType } from "@agent-harness/kernel";
import type { IKernel } from "@agent-harness/kernel";
import { ForgeId, RepoKind } from "@agent-harness/core/Projects";
import { runGit } from "@agent-harness/plugin-projects/Git";

// The built-in project types (plugin `projects`) through the kernel's registry, on temporary repositories removed afterwards (docs/PROJECTS.md).

const MODULE = "@agent-harness/plugin-projects/Detect";
let base = "";
let kernel: IKernel | undefined;
const at = (name: string): string => join(base, name);
const git = (cwd: string, ...args: string[]): string => runGit(["-c", "user.name=t", "-c", "user.email=t@t", ...args], cwd);

beforeAll(() => {
  base = realpathSync(mkdtempSync(join(tmpdir(), "ah-detect-")));
  mkdirSync(at("plain"));
  mkdirSync(at("repo"));
  git(at("repo"), "init", "-q", "-b", "main");
  writeFileSync(at("repo/a.txt"), "a");
  git(at("repo"), "add", ".");
  git(at("repo"), "commit", "-q", "-m", "first");
  git(at("repo"), "remote", "add", "origin", "https://github.com/acme/widgets.git");
  git(at("repo"), "worktree", "add", "-q", "-b", "side", at("linked"));
});

afterEach(async () => {
  await kernel?.dispose();
  kernel = undefined;
});

afterAll(() => {
  try {
    git(at("repo"), "worktree", "prune");
  } catch {
    // the folder is removed next
  }
  rmSync(base, { recursive: true, force: true });
});

const boot = async (options?: Record<string, unknown>): Promise<IKernel> => {
  kernel = await bootHarness({ plugins: [] });
  await kernel.mount({ id: "projects", module: MODULE, ...(options ? { options } : {}) });
  return kernel;
};

describe("the built-in project types", () => {
  const cases: { name: string; path: () => string; type: string; kind: string }[] = [
    { name: "a plain folder", path: () => at("plain"), type: "folder", kind: RepoKind.Folder },
    { name: "a git repo", path: () => at("repo"), type: "coding", kind: RepoKind.Git },
    { name: "a linked worktree", path: () => at("linked"), type: "coding", kind: RepoKind.Git },
  ];
  test.each(cases)("$name", async ({ path, type, kind }) => {
    const { root } = await boot();
    const found = await detectProjectType(root.projectTypes, path());
    expect(found.skipped).toEqual([]);
    expect(found.match).toMatchObject({ type, kind });
  });

  test("a repo gives its branch and the remotes parsed to host, owner, repo and forge", async () => {
    const { root } = await boot();
    const found = await detectProjectType(root.projectTypes, at("repo"));
    expect(found.match?.detected).toMatchObject({
      root: at("repo").replaceAll("\\", "/"),
      branch: "main",
      defaultBranch: "main",
      linkedWorktree: false,
      mainCheckout: null,
      remotes: [{ name: "origin", url: "https://github.com/acme/widgets.git", host: "github.com", owner: "acme", repo: "widgets", forge: ForgeId.Github }],
    });
  });

  test("a linked worktree says so and names its main checkout", async () => {
    const { root } = await boot();
    const found = await detectProjectType(root.projectTypes, at("linked"));
    expect(found.match?.detected).toMatchObject({ linkedWorktree: true, branch: "side" });
    expect(String((found.match?.detected as { mainCheckout: string }).mainCheckout).replaceAll("\\", "/")).toBe(at("repo").replaceAll("\\", "/"));
  });

  test("a path that does not exist is not claimed", async () => {
    const { root } = await boot();
    expect((await detectProjectType(root.projectTypes, at("missing"))).match).toBeNull();
  });

  test("a git refusal is reported with git's message, and the folder type still answers", async () => {
    const refuse = (): string => {
      throw new Error("fatal: detected dubious ownership in repository");
    };
    const { root } = await boot({ runGit: refuse });
    const found = await detectProjectType(root.projectTypes, at("repo"));
    expect(found.skipped).toEqual([{ type: "coding", error: "fatal: detected dubious ownership in repository" }]);
    expect(found.match).toMatchObject({ type: "folder", kind: RepoKind.Folder });
  });

  test("unmounting the plugin empties the registry", async () => {
    const { root } = await boot();
    expect(root.projectTypes.ids().sort()).toEqual(["coding", "folder"]);
    await kernel?.unmount("projects");
    expect(root.projectTypes.ids()).toEqual([]);
  });
});
