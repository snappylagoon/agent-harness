import { afterAll, beforeAll, describe, expect, setDefaultTimeout, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { AiCallerSchema } from "@agent-harness/core/Caller";
import { createHost } from "@agent-harness/host";
import type { IHost } from "@agent-harness/host";
import { branchChangesDiff, branchChangesList } from "@agent-harness/host/methods/BranchChanges";
import type { BranchChangesHost } from "@agent-harness/host/methods/BranchChanges";
import { SnapshotOff } from "@agent-harness/host/Snapshots";
import { BRANCH_DIFF_MAX_FILES, runGit } from "@agent-harness/plugin-projects";

// `sessions.branch_changes.*`: the host side, over real temp git repos.

// each test runs real git processes: slow on a loaded machine
setDefaultTimeout(60_000);

const ann = AiCallerSchema.parse({ id: "ann" });
const bob = AiCallerSchema.parse({ id: "bob" });
let base: string;
let host: IHost;
let sessionId: string;

beforeAll(async () => {
  base = mkdtempSync(join(tmpdir(), "branch-chg-"));
  host = await createHost({
    plugins: [
      { id: "storage", module: "@agent-harness/plugin-storage/Storage", options: { url: `libsql:${base.replaceAll("\\", "/")}/host.db` } },
      { id: "fake", module: "@agent-harness/plugin-providers/Fake", options: { replies: ["hello"] } },
      { id: "own", module: "@agent-harness/plugin-harnesses/AgentHarness" },
      { id: "router", module: "@agent-harness/plugin-harnesses/Router" },
    ] as never,
    agent: { model: "fake:scripted" },
    embedding: "none",
    loops: { embedding: false, files: false, recovery: false, turns: false } as never,
  });
  sessionId = (await host.createSession({ caller: ann })).session.id;
}, 60_000);

afterAll(async () => {
  await host.dispose();
  try {
    rmSync(base, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  } catch {
    // left for the OS
  }
});

const call = { caller: ann, get sessionId() { return sessionId; } };

/** A repo on branch `feat` that forked from `main` with a recorded base, and `extra` more files committed on it. */
function repo(name: string, extra = 0): string {
  const dir = join(mkdtempSync(join(base, "r-")), name);
  mkdirSync(dir);
  runGit(["init", "-q", "-b", "main"], dir);
  runGit(["config", "core.autocrlf", "false"], dir);
  runGit(["config", "user.name", "t"], dir);
  runGit(["config", "user.email", "t@t"], dir);
  writeFileSync(join(dir, "a.txt"), "a0\n");
  runGit(["add", "."], dir);
  runGit(["commit", "-q", "-m", "first"], dir);
  runGit(["checkout", "-q", "-b", "feat"], dir);
  runGit(["config", "branch.feat.base", "main"], dir);
  writeFileSync(join(dir, "a.txt"), "a0\na1\n");
  for (let i = 0; i < extra; i += 1) writeFileSync(join(dir, `f${String(i).padStart(4, "0")}.txt`), "x\n");
  runGit(["add", "."], dir);
  runGit(["commit", "-q", "-m", "work"], dir);
  return dir;
}

const hostOf = (repos: readonly string[]): BranchChangesHost => Object.create(host, { taskFolderRepos: { value: async () => repos } }) as BranchChangesHost;

describe("the list", () => {
  test("names the repo, branch, base and files with line counts", async () => {
    const dir = repo("api");
    expect(await branchChangesList(hostOf([dir]), call)).toEqual({
      repos: [{ repo: "api", branch: "feat", base: "main", files: [{ path: "a.txt", status: "modified", added: 1, removed: 0 }], truncated: false, omitted: 0 }],
    });
  });

  test("the truncated marker passes through", async () => {
    const dir = repo("big", BRANCH_DIFF_MAX_FILES + 3);
    const answer = (await branchChangesList(hostOf([dir]), call)) as unknown as { repos: { files: unknown[]; truncated: boolean; omitted: number }[] };
    expect([answer.repos[0]?.files.length, answer.repos[0]?.truncated, answer.repos[0]?.omitted]).toEqual([BRANCH_DIFF_MAX_FILES, true, 4]);
  });

  test("a repo with no base that resolves shows no files", async () => {
    const dir = repo("nobase");
    runGit(["config", "--unset", "branch.feat.base"], dir);
    runGit(["branch", "-m", "main", "trunk"], dir);
    expect(await branchChangesList(hostOf([dir]), call)).toMatchObject({ repos: [{ repo: "nobase", base: null, files: [] }] });
  });
});

describe("the diff of one file", () => {
  test("is the unified hunks of that file", async () => {
    const dir = repo("api");
    const answer = await branchChangesDiff(hostOf([dir]), { ...call, path: "a.txt" });
    expect(answer).toMatchObject({ repo: "api", path: "a.txt", status: "modified", added: 1, removed: 0, binary: false, truncated: false });
    expect((answer as { hunks: { lines: unknown[] }[] }).hunks[0]?.lines).toEqual([{ kind: "same", text: "a0" }, { kind: "added", text: "a1" }]);
  });
});

describe("off and access", () => {
  test("a session with no task folder answers off", async () => {
    expect(await branchChangesList(hostOf([]), call)).toEqual({ off: SnapshotOff.NoFolder });
    expect(await branchChangesDiff(hostOf([]), { ...call, path: "a.txt" })).toEqual({ off: SnapshotOff.NoFolder });
  });

  test("a caller who cannot see the session gets session_not_found", async () => {
    const mine = hostOf([repo("api")]);
    await expect(branchChangesList(mine, { caller: bob, sessionId })).rejects.toMatchObject({ code: "session_not_found" });
    await expect(branchChangesDiff(mine, { caller: bob, sessionId, path: "a.txt" })).rejects.toMatchObject({ code: "session_not_found" });
  });
});
