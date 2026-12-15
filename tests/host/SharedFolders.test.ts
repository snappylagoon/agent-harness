import { afterEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { samePlace } from "@agent-harness/agent";
import { AiCallerSchema } from "@agent-harness/core/Caller";
import { createHost } from "@agent-harness/host";
import type { IHost } from "@agent-harness/host";

// `projects.folders.shared` over the host: the folders two or more projects the caller may view hold as a repo.

const ann = AiCallerSchema.parse({ id: "ann" });
const bob = AiCallerSchema.parse({ id: "bob" });
const dirs: string[] = [];
const hosts: IHost[] = [];

async function open() {
  const dir = mkdtempSync(join(tmpdir(), "host-shr-"));
  dirs.push(dir);
  const host = await createHost({
    plugins: [
      { id: "storage", module: "@agent-harness/plugin-storage/Storage", options: { url: `libsql:${dir.replaceAll("\\", "/")}/host.db` } },
      { id: "fake", module: "@agent-harness/plugin-providers/Fake", options: { replies: [] } },
      { id: "own", module: "@agent-harness/plugin-harnesses/AgentHarness" },
      { id: "router", module: "@agent-harness/plugin-harnesses/Router" },
    ] as never,
    projects: join(dir, "projects"),
    workspaceFolders: join(dir, "state", "workspace-folders.json"),
    agent: { model: "fake:scripted" },
    embedding: "none",
    loops: { embedding: false, files: false, recovery: false, turns: false } as never,
  });
  hosts.push(host);
  const folder = (name: string): string => {
    const path = join(dir, name);
    mkdirSync(path, { recursive: true });
    return path;
  };
  return { host, folder };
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

describe("projects.folders.shared", () => {
  test.each([0, 1, 2, 3])("%i project(s) holding one folder", async (count) => {
    const { host, folder } = await open();
    const path = folder("lib");
    for (let n = 0; n < count; n++) {
      await host.createProject({ caller: ann, name: `P${n}`, repos: [path] });
    }
    const shared = await host.listSharedFolders({ caller: ann });
    expect(shared.map((one) => one.projects.map((p) => p.name))).toEqual(count >= 2 ? [Array.from({ length: count }, (_, n) => `P${n}`)] : []);
  });

  test("one project holding a path twice does not share it", async () => {
    const { host, folder } = await open();
    const path = folder("lib");
    const made = await host.createProject({ caller: ann, name: "Solo", repos: [path] });
    await host.addProjectRepo({ caller: ann, projectId: made.project.id, path, name: "again" }).catch(() => undefined);
    expect(await host.listSharedFolders({ caller: ann })).toEqual([]);
  });

  test("a project the caller cannot view is not counted", async () => {
    const { host, folder } = await open();
    const path = folder("lib");
    await host.createProject({ caller: ann, name: "Mine", repos: [path] });
    await host.createProject({ caller: bob, name: "Hers", repos: [path] });
    expect(await host.listSharedFolders({ caller: ann })).toEqual([]);
    expect(await host.listSharedFolders({ caller: bob })).toEqual([]);
  });

  test("exclude_project_id leaves out the folders that project holds", async () => {
    const { host, folder } = await open();
    const [a, b] = [folder("a"), folder("b")];
    const one = await host.createProject({ caller: ann, name: "One", repos: [a] });
    await host.createProject({ caller: ann, name: "Two", repos: [a, b] });
    await host.createProject({ caller: ann, name: "Three", repos: [b] });
    expect((await host.listSharedFolders({ caller: ann })).length).toBe(2);
    const rest = await host.listSharedFolders({ caller: ann, excludeProjectId: one.project.id });
    expect(rest.map((f) => f.projects.map((p) => p.name))).toEqual([["Two", "Three"]]);
  });
});

test.each([
  ["/a/b", "/a/b", true],
  ["/a/b", "/a/c", false],
])("samePlace %s %s", (x, y, same) => {
  expect(samePlace(x, y)).toBe(same);
});

test.skipIf(process.platform !== "win32")("samePlace ignores case and separators on Windows", () => {
  expect(samePlace("C:\\Work\\Lib", "c:/work/lib")).toBe(true);
});
