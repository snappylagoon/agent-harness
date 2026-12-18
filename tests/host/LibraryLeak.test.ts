import { afterEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { WorkspaceAccess, workspaceFolderStore } from "@agent-harness/agent";
import { AiCallerSchema } from "@agent-harness/core/Caller";
import { createHost } from "@agent-harness/host";
import type { IHost } from "@agent-harness/host";
import { cleanWorkspaceFolderLibrary } from "@agent-harness/host/methods/WorkspaceFolders";

// The library of workspace folders is not written by projects: a repo added to or removed from a project, or a project removed, leaves the library file as it was.
// The one-time cleanup removes what the earlier version wrote (a path a project repo holds, with ask access) and sets a marker.

const ann = AiCallerSchema.parse({ id: "ann" });
const dirs: string[] = [];
const hosts: IHost[] = [];

async function open(again?: { readonly dir: string; readonly listName: string }) {
  const dir = again?.dir ?? mkdtempSync(join(tmpdir(), "host-leak-"));
  if (again === undefined) dirs.push(dir);
  const list = join(dir, "state", again?.listName ?? "workspace-folders.json");
  const host = await createHost({
    plugins: [
      { id: "storage", module: "@agent-harness/plugin-storage/Storage", options: { url: `libsql:${dir.replaceAll("\\", "/")}/host.db` } },
      { id: "fake", module: "@agent-harness/plugin-providers/Fake", options: { replies: [] } },
      { id: "own", module: "@agent-harness/plugin-harnesses/AgentHarness" },
      { id: "router", module: "@agent-harness/plugin-harnesses/Router" },
    ] as never,
    projects: join(dir, "projects"),
    workspaceFolders: list,
    agent: { model: "fake:scripted" },
    embedding: "none",
    loops: { embedding: false, files: false, recovery: false, turns: false } as never,
  });
  hosts.push(host);
  const folder = (name: string): string => {
    const path = join(dir, name);
    mkdirSync(path, { recursive: true });
    writeFileSync(join(path, "a.txt"), name);
    return path;
  };
  return { host, folder, list, dir };
}

afterEach(async () => {
  await Promise.all(hosts.splice(0).map((host) => host.dispose()));
  for (const dir of dirs.splice(0)) {
    try {
      rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
    } catch {
      // a file the OS still holds is a temp file: left for it
    }
  }
});

type Library = "empty" | "same ask" | "same full" | "other";
const libraries: readonly Library[] = ["empty", "same ask", "same full", "other"];
const actions = ["repo add", "repo remove", "project remove"] as const;

describe("a project never changes the library", () => {
  test.each(actions.flatMap((action) => libraries.map((library) => [action, library] as const)))("%s with a library that is %s leaves it as it was", async (action, library) => {
    const { host, folder, list } = await open();
    const repo = folder("repo");
    const other = folder("other");
    const made = await host.createProject({ caller: ann, name: "P", repos: action === "repo add" ? [] : [repo] });
    // the library is set after the project exists, as a person would
    if (library === "same ask") await host.addWorkspaceFolder({ caller: ann, path: repo, access: "ask" });
    if (library === "same full") workspaceFolderStore(list).add(repo, WorkspaceAccess.Full);
    if (library === "other") await host.addWorkspaceFolder({ caller: ann, path: other, access: "ask" });
    const before = host.listWorkspaceFolders().items;

    if (action === "repo add") await host.addProjectRepo({ caller: ann, projectId: made.project.id, path: repo });
    if (action === "repo remove") await host.removeProjectRepo({ caller: ann, projectId: made.project.id, repoId: made.repos[0]!.id });
    if (action === "project remove") await host.removeProject({ caller: ann, projectId: made.project.id });

    expect(host.listWorkspaceFolders().items).toEqual(before);
  }, 30_000);

  test("adding a folder makes no project", async () => {
    const { host, folder } = await open();
    await host.addWorkspaceFolder({ caller: ann, path: folder("lib"), access: "ask" });
    expect(await host.listProjects({ caller: ann })).toEqual([]);
  });
});

describe("the one-time cleanup of the library", () => {
  /** A project holds `repo`; a second host over the same data starts with the file the earlier version wrote. */
  async function second() {
    const first = await open();
    const repo = first.folder("repo");
    const kept = first.folder("kept");
    const full = first.folder("full");
    await first.host.createProject({ caller: ann, name: "P", repos: [repo, full] });
    await first.host.dispose();
    hosts.splice(hosts.indexOf(first.host), 1);
    const legacy = join(first.dir, "state", "legacy.json");
    const entry = (path: string, access: string) => ({ path, access });
    writeFileSync(legacy, JSON.stringify({ folders: [entry(repo, "ask"), entry(kept, "ask"), entry(full, "full")] }));
    const again = await open({ dir: first.dir, listName: "legacy.json" });
    return { ...again, repo, kept, full };
  }

  test("removes a path only when a project repo holds it and its access is ask, and sets the marker", async () => {
    const { host, repo, kept, full } = await second();
    const paths = host.listWorkspaceFolders().items.map((one) => [one.path.toLowerCase(), one.access]);
    expect(paths).toEqual([[kept.toLowerCase(), "ask"], [full.toLowerCase(), "full"]].map(([path, access]) => [path, access]));
    expect(paths.some(([path]) => path === repo.toLowerCase())).toBe(false);
  }, 30_000);

  test("a second run removes nothing", async () => {
    const { host, list } = await second();
    const before = host.listWorkspaceFolders().items;
    expect(JSON.parse(readFileSync(list, "utf8")).library_cleaned).toBe(true);
    expect(await cleanWorkspaceFolderLibrary(host)).toEqual([]);
    expect(host.listWorkspaceFolders().items).toEqual(before);
  }, 30_000);
});
