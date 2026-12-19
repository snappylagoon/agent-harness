import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import type { AiCaller } from "@agent-harness/core";
import { workspaceFolderStore } from "@agent-harness/agent";
import type { IHost } from "@agent-harness/host";
import { FIND_DEFAULT_LIMIT, FIND_MAX_LIMIT, FIND_MAX_VISITED, filesFind } from "@agent-harness/host/methods/FilesFind";

// `files.find`: files and folders by name under the granted roots. The host is the members the method reads.

const caller = { id: "ann" } as unknown as AiCaller;
let base: string;
let work: string;
let extra: string;
let outside: string;
let projectRoot: string;
let repo: string;
let otherProject: string;
let foldersFile: string;
let linked = false;

const hostOf = (workspace: string | null): IHost =>
  ({
    sessionWorkspace: async () => ({ path: workspace, exists: workspace !== null }),
    // the session's reach: the shared folders (never the library), as `rootsOf` reads it for a session alone
    sessionReach: async () => [{ path: extra, access: "ask" }],
    workspaceFoldersFile: foldersFile,
    listProjectRepos: async () => [{ name: "repo", path: repo }],
    getProject: async () => ({ project: { name: "p", rootPath: projectRoot }, repos: [] }),
  }) as unknown as IHost;
const find = (host: IHost, input: { sessionId?: string; projectId?: string; query: string; kind?: "file" | "folder"; limit?: number }) => filesFind(host, { caller, ...input });
const namesOf = (out: { items: readonly { name: string }[] }) => out.items.map((item) => item.name);

beforeAll(() => {
  base = mkdtempSync(join(tmpdir(), "ah-find-"));
  work = join(base, "work");
  extra = join(base, "extra");
  outside = join(base, "outside");
  projectRoot = join(base, "proj");
  repo = join(projectRoot, "repo");
  otherProject = join(base, "other");
  for (const folder of [work, extra, outside, otherProject, repo, join(work, "src"), join(work, "node_modules", "dep"), join(work, ".git")]) {
    mkdirSync(folder, { recursive: true });
  }
  writeFileSync(join(work, "src", "widget.ts"), "x");
  writeFileSync(join(work, "node_modules", "dep", "widget.js"), "x");
  writeFileSync(join(work, ".git", "widget.cfg"), "x");
  writeFileSync(join(extra, "widget-shared.md"), "x");
  writeFileSync(join(outside, "widget-out.txt"), "x");
  writeFileSync(join(projectRoot, "widget-root.md"), "x");
  writeFileSync(join(repo, "widget-repo.ts"), "x");
  writeFileSync(join(otherProject, "widget-other.ts"), "x");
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

describe("files.find", () => {
  test("a chat finds in its workspace and the shared folders, skipping ignored folders", async () => {
    const out = await find(hostOf(work), { sessionId: "s", query: "widget" });
    expect(namesOf(out).sort()).toEqual(["widget-shared.md", "widget.ts"]);
    expect(out.items.find((item) => item.name === "widget.ts")).toEqual({ name: "widget.ts", path: join(work, "src", "widget.ts"), dir: join(work, "src"), kind: "file", root: work });
    expect(out.truncated).toBe(false);
  });

  test("a project finds in its root and its repo, never in another project", async () => {
    const out = await find(hostOf(null), { projectId: "p", query: "widget" });
    expect(namesOf(out).sort()).toEqual(["widget-repo.ts", "widget-root.md"]);
  });

  test("a link is neither listed nor followed", async () => {
    if (!linked) {
      console.warn("SKIP: this OS could not make a link without privilege");
      return;
    }
    const out = await find(hostOf(work), { sessionId: "s", query: "out" });
    expect(namesOf(out)).toEqual([]);
  });

  test.each<[string, "file" | "folder", string[]]>([
    ["files only", "file", ["widget.ts"]],
    ["folders only", "folder", []],
  ])("kind: %s", async (_name, kind, expected) => {
    expect(namesOf(await find(hostOf(work), { sessionId: "s", query: "widget.ts", kind }))).toEqual(expected);
    expect(namesOf(await find(hostOf(work), { sessionId: "s", query: "src", kind: "folder" }))).toEqual(["src"]);
  });

  test("a match is without case, and a path match finds the files under a folder", async () => {
    expect(namesOf(await find(hostOf(work), { sessionId: "s", query: "WIDGET.TS" }))).toEqual(["widget.ts"]);
    expect(namesOf(await find(hostOf(work), { sessionId: "s", query: "src/wid" }))).toEqual(["widget.ts"]);
  });

  test("ranking: name prefix, then name contains, then path contains; shorter path first", async () => {
    const dir = join(base, "rank");
    mkdirSync(join(dir, "lib"), { recursive: true });
    for (const name of ["a-lib.ts", "lib.ts", "xlib.ts", "libs.ts"]) {
      writeFileSync(join(dir, name), "x");
    }
    writeFileSync(join(dir, "lib", "inner.ts"), "x");
    const out = await find(hostOf(dir), { sessionId: "s", query: "lib" });
    expect(namesOf(out)).toEqual(["lib", "lib.ts", "libs.ts", "xlib.ts", "a-lib.ts", "inner.ts"]);
  });

  test.each<[string, number | undefined, number, boolean]>([
    ["the default", undefined, FIND_DEFAULT_LIMIT, true],
    ["a limit", 5, 5, true],
    ["a limit above the maximum is clamped", 1000, FIND_MAX_LIMIT, true],
    ["a limit that holds everything", 100, 40, false],
  ])("limit: %s", async (_name, limit, count, truncated) => {
    const total = limit === 100 ? 40 : 150;
    const dir = join(base, `limit-${String(limit)}`);
    mkdirSync(dir, { recursive: true });
    for (let n = 0; n < total; n += 1) {
      writeFileSync(join(dir, `f${n}.txt`), "x");
    }
    const out = await find(hostOf(dir), { sessionId: "s", query: "f", limit });
    expect(out.items.length).toBe(count);
    expect(out.truncated).toBe(truncated);
  });

  test("no root is an empty list", async () => {
    const out = await find(hostOf(null), { sessionId: "s", query: "widget" }).then((one) => one);
    expect(out.items.some((item) => item.name === "widget.ts")).toBe(false);
    const none = { sessionWorkspace: async () => ({ path: null, exists: false }), sessionReach: async () => [], workspaceFoldersFile: null } as unknown as IHost;
    expect(await find(none, { sessionId: "s", query: "widget" })).toEqual({ items: [], truncated: false });
  });

  test("a deep match is found when the tree holds more entries than one walk may visit", async () => {
    // one tree with more than FIND_MAX_VISITED entries: 41 sibling branches, each five levels down holding tiny files (the bulk),
    // and the target at depth 5 beside them (a/b/c/chat/deep-target.ts). The walk goes one level per round, so the fifth round holds
    // the target and the first files of the bulk together; the bound cuts the bulk and says so, and the target is still found.
    const dir = join(base, "deep");
    const targetFolder = join(dir, "a", "b", "c", "chat");
    mkdirSync(targetFolder, { recursive: true });
    writeFileSync(join(targetFolder, "deep-target.ts"), "x");
    const perBranch = Math.ceil(FIND_MAX_VISITED / 41) + 1;
    let made = 0;
    for (let s = 0; s < 41; s += 1) {
      const bulk = join(dir, `s${String(s).padStart(2, "0")}`, "x", "y", "z", "w");
      mkdirSync(bulk, { recursive: true });
      for (let n = 0; n < perBranch; n += 1) {
        writeFileSync(join(bulk, `f${n}.txt`), "x");
        made += 1;
      }
    }
    expect(made).toBeGreaterThan(FIND_MAX_VISITED);
    const out = await find(hostOf(dir), { sessionId: "s", query: "deep-target" });
    expect(namesOf(out)).toEqual(["deep-target.ts"]);
    expect(out.items[0]?.path).toBe(join(targetFolder, "deep-target.ts"));
    expect(out.truncated).toBe(true);
  });

  test.each<[string, string, boolean]>([
    ["a target with Cargo.toml beside it is a Rust build output", "cargo", false],
    ["a target holding .rustc_info.json is a Rust build output", "rustc", false],
    ["a target holding CACHEDIR.TAG is a Rust build output", "cachedir", false],
    ["an ordinary target folder is searched", "plain", true],
  ])("target: %s", async (_name, marker, searched) => {
    const dir = join(base, `target-${marker}`);
    mkdirSync(join(dir, "target"), { recursive: true });
    writeFileSync(join(dir, "target", "inside.txt"), "x");
    if (marker === "cargo") {
      writeFileSync(join(dir, "Cargo.toml"), "x");
    } else if (marker === "rustc") {
      writeFileSync(join(dir, "target", ".rustc_info.json"), "x");
    } else if (marker === "cachedir") {
      writeFileSync(join(dir, "target", "CACHEDIR.TAG"), "x");
    }
    const out = await find(hostOf(dir), { sessionId: "s", query: "inside" });
    expect(namesOf(out)).toEqual(searched ? ["inside.txt"] : []);
  });

  test("a bound cuts a runaway walk and says so", async () => {
    // the wide tree above has more entries than FIND_MAX_VISITED: a walk that finds nothing it looks for still stops at the bound and says so,
    // rather than walking on until the time budget or the disk runs out. The limit is the maximum, so the limit cannot cut an empty answer, only the bound.
    const out = await find(hostOf(join(base, "deep")), { sessionId: "s", query: "no-such-name-xyzzy", limit: FIND_MAX_LIMIT });
    expect(out.items).toEqual([]);
    expect(out.truncated).toBe(true);
  });
});
