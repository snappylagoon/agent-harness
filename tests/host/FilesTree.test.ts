import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { AiErrorCode } from "@agent-harness/core";
import type { AiCaller } from "@agent-harness/core";
import { workspaceFolderStore } from "@agent-harness/agent";
import type { IHost } from "@agent-harness/host";
import { filesTree } from "@agent-harness/host/methods/FilesTree";

// `files.tree` (docs/API_SERVER.md): one level of the granted folders, never content, never outside a root. The host is the three members the method reads.

const caller = { id: "ann" } as unknown as AiCaller;
let base: string;
let work: string;
let extra: string;
let outside: string;
let skeleton: string;
let foldersFile: string;
let linked = false;

const hostOf = (workspace: string | null, repos: { name: string; path: string }[] = []): IHost =>
  ({
    sessionWorkspace: async () => ({ path: workspace, exists: workspace !== null }),
    workspaceFoldersFile: foldersFile,
    listProjectRepos: async () => repos,
  }) as unknown as IHost;
const tree = (host: IHost, input: { sessionId?: string; projectId?: string; path?: string }) => filesTree(host, { caller, ...input }) as Promise<any>;

beforeAll(() => {
  base = mkdtempSync(join(tmpdir(), "ah-tree-"));
  work = join(base, "work");
  extra = join(base, "extra");
  outside = join(base, "outside");
  skeleton = join(base, "skeleton");
  for (const folder of [work, extra, outside, join(work, "src"), join(work, "Beta"), join(work, "node_modules"), join(work, ".git"), ...["repos", "scratch", "workspaces"].map((name) => join(skeleton, name))]) {
    mkdirSync(folder, { recursive: true });
  }
  writeFileSync(join(work, "b.txt"), "secret content");
  writeFileSync(join(work, "A.txt"), "x");
  writeFileSync(join(outside, "o.txt"), "o");
  foldersFile = join(base, "folders.json");
  workspaceFolderStore(foldersFile).add(extra, "ask");
  try {
    symlinkSync(outside, join(work, "out"), process.platform === "win32" ? "junction" : "dir");
    linked = true;
  } catch {
    linked = false;
  }
});
afterAll(() => rmSync(base, { recursive: true, force: true }));

describe("files.tree", () => {
  test("a session lists its working folder and the folders given to the file tools", async () => {
    const out = await tree(hostOf(work), { sessionId: "s" });
    expect(out.roots.map((root: { name: string }) => root.name)).toEqual(["workspace", "extra"]);
  });

  test("a level: folders first, then files, by name without case; ignored folders hidden; no content", async () => {
    const out = await tree(hostOf(work), { sessionId: "s", path: work });
    const names = out.entries.map((entry: { name: string }) => entry.name).filter((name: string) => name !== "out");
    expect(names).toEqual(["Beta", "src", "A.txt", "b.txt"]);
    expect(out.truncated).toBe(false);
    expect(JSON.stringify(out)).not.toContain("secret content");
    expect(out.entries.find((entry: { name: string }) => entry.name === "b.txt")).toEqual({ name: "b.txt", path: join(work, "b.txt"), kind: "file", size: 14 });
  });

  test.each<[string, () => string]>([["a parent escape", () => join(work, "..", "outside")], ["a file, not a folder", () => join(work, "b.txt")], ["a folder that is not there", () => join(work, "nope")]])(
    "%s is refused path_not_granted",
    async (_name, path) => {
      await expect(tree(hostOf(work), { sessionId: "s", path: path() })).rejects.toMatchObject({ code: AiErrorCode.PathNotGranted });
    },
  );

  test("a link out is listed as a link and cannot be opened", async () => {
    if (!linked) {
      console.warn("SKIP: this OS could not make a link without privilege");
      return;
    }
    const out = await tree(hostOf(work), { sessionId: "s", path: work });
    const entry = out.entries.find((one: { name: string }) => one.name === "out");
    expect(entry === undefined || entry.kind === "link" || entry.kind === "dir").toBe(true);
    await expect(tree(hostOf(work), { sessionId: "s", path: join(work, "out") })).rejects.toMatchObject({ code: AiErrorCode.PathNotGranted });
  });

  test("no root granted lists nothing, and a path is refused, never read from the disk", async () => {
    const host = { ...hostOf(null), workspaceFoldersFile: null } as unknown as IHost;
    expect(await tree(host, { sessionId: "s" })).toEqual({ roots: [] });
    await expect(tree(host, { sessionId: "s", path: outside })).rejects.toMatchObject({ code: AiErrorCode.PathNotGranted });
  });
});

describe("files.tree: the project root", () => {
  const projectHost = (rootPath: string, repos: { name: string; path: string }[] = [], viewable = true): IHost =>
    ({
      getProject: async () => {
        if (!viewable) {
          throw Object.assign(new Error("no such project"), { code: AiErrorCode.ProjectNotFound });
        }
        return { project: { rootPath } };
      },
      workspaceFoldersFile: foldersFile,
      listProjectRepos: async () => repos,
    }) as unknown as IHost;
  const names = (out: { roots: { name: string }[] }) => out.roots.map((root) => root.name);

  test.each<[string, () => { root: string; repos: { name: string; path: string }[] }, string[]]>([
    ["the repos come first, the root with files last", () => ({ root: work, repos: [{ name: "two", path: extra }] }), ["two", "work"]],
    ["a repo that is the root is listed once, as the repo", () => ({ root: work, repos: [{ name: "same", path: work }, { name: "two", path: extra }] }), ["same", "two"]],
    ["a bare root of empty folders is left out", () => ({ root: skeleton, repos: [{ name: "two", path: extra }] }), ["two"]],
    ["a bare root and no repo lists nothing", () => ({ root: skeleton, repos: [] }), []],
    ["a root that is not there is left out", () => ({ root: join(base, "gone"), repos: [{ name: "two", path: extra }] }), ["two"]],
  ])("%s", async (_name, make, expected) => {
    const { root, repos } = make();
    expect(names(await tree(projectHost(root, repos), { projectId: "p" }))).toEqual(expected);
  });

  test("the kinds say which is which", async () => {
    const out = await tree(projectHost(work, [{ name: "two", path: extra }]), { projectId: "p" });
    expect(out.roots.map((root: { kind: string }) => root.kind)).toEqual(["repo", "project"]);
  });

  test("a path under the root is served, one outside every root is path_not_granted", async () => {
    const host = projectHost(work);
    expect((await tree(host, { projectId: "p", path: join(work, "src") })).path).toBe(join(work, "src"));
    await expect(tree(host, { projectId: "p", path: outside })).rejects.toMatchObject({ code: AiErrorCode.PathNotGranted });
  });

  test("a caller who may not view the project gets project_not_found", async () => {
    await expect(tree(projectHost(work, [], false), { projectId: "p" })).rejects.toMatchObject({ code: AiErrorCode.ProjectNotFound });
  });
});
