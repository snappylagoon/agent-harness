import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { AiErrorCode } from "@agent-harness/core";
import type { AiCaller } from "@agent-harness/core";
import type { IHost } from "@agent-harness/host";
import { filesTree } from "@agent-harness/host/methods/FilesTree";
import { filesView } from "@agent-harness/host/methods/FilesView";
import type { SessionTaskFolder } from "@agent-harness/host/methods/FilesTaskFolder";

// Explorer roots follow the task folder (docs/PROJECTS.md, "Explorer roots"): `files.tree` and `files.view` with a session and a project together.

const caller = { id: "ann" } as unknown as AiCaller;
let base: string;
let main: string;
let tree: string;

const hostOf = (bound: SessionTaskFolder | null): IHost =>
  ({
    sessionTaskFolder: async () => bound,
    sessionWorkspace: async () => ({ path: null, exists: false }),
    workspaceFoldersFile: null,
    getProject: async () => ({ project: { id: "p1", rootPath: base } }),
    listProjectRepos: async () => [{ name: "api", path: main }],
  }) as unknown as IHost;
const folder = (over: Partial<SessionTaskFolder> = {}): SessionTaskFolder => ({ projectId: "p1", name: "t1", folder: join(base, "workspaces", "t1"), missing: false, repos: [{ name: "api", path: tree, branch: "feat/x" }], ...over });
const roots = async (host: IHost): Promise<any> => filesTree(host, { caller, sessionId: "s", projectId: "p1" });

beforeAll(() => {
  base = mkdtempSync(join(tmpdir(), "ah-ttf-"));
  main = join(base, "repos", "api");
  tree = join(base, "workspaces", "t1", "api");
  for (const dir of [main, tree]) {
    mkdirSync(dir, { recursive: true });
  }
  writeFileSync(join(main, "m.txt"), "main");
  writeFileSync(join(tree, "w.txt"), "worktree");
});
afterAll(() => rmSync(base, { recursive: true, force: true }));

describe("files.tree with a session and a project", () => {
  test("a bound session lists the worktrees with their branch and the task folder", async () => {
    expect(await roots(hostOf(folder()))).toEqual({ roots: [{ name: "api", path: tree, kind: "repo", branch: "feat/x" }], taskFolder: { name: "t1", missing: false } });
  });

  test.each<[string, () => SessionTaskFolder | null]>([
    ["a session in no task folder", () => null],
    ["a task folder of another project", () => folder({ projectId: "other" })],
  ])("%s lists the project roots", async (_name, bound) => {
    const out = await roots(hostOf(bound()));
    expect(out.roots[0]).toEqual({ name: "api", path: main, kind: "repo" });
    expect(out.taskFolder).toBeUndefined();
  });

  test("a missing task folder lists no roots and says so", async () => {
    expect(await roots(hostOf(folder({ missing: true, repos: [] })))).toEqual({ roots: [], taskFolder: { name: "t1", missing: true } });
  });

  test("a session alone does not read the task folder", async () => {
    const out = (await filesTree(hostOf(folder()), { caller, sessionId: "s" })) as any;
    expect(out.roots).toEqual([]);
  });
});

describe("files.view with a session and a project", () => {
  const view = (path: string) => filesView(hostOf(folder()), { caller, sessionId: "s", projectId: "p1", path });

  test("a file under a worktree is read", async () => {
    expect((await view(join(tree, "w.txt"))).content).toBe("worktree");
  });

  test("the main checkout of a repo is refused", async () => {
    await expect(view(join(main, "m.txt"))).rejects.toMatchObject({ code: AiErrorCode.PathNotGranted });
  });
});
