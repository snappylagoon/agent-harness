import { afterAll, afterEach, beforeAll, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { AiCallerSchema } from "@agent-harness/core/Caller";
import { EventType } from "@agent-harness/event-bus";
import { createHost } from "@agent-harness/host";
import type { IHost } from "@agent-harness/host";
import { SnapshotOff, baseSnapshotId, createTurnSnapshots } from "@agent-harness/host/Snapshots";
import { startTurnSnapshots, turnChangesDiff, turnChangesList, turnChangesUndo } from "@agent-harness/host/methods/TurnChanges";
import type { TurnChangesHost } from "@agent-harness/host/methods/TurnChanges";
import { checkpointTurnEnd, checkpointTurnStart, taskFolderRepos, turnChangesFromRefs } from "@agent-harness/host/methods/TurnCheckpoints";
import { listCheckpoints, runGit } from "@agent-harness/plugin-projects";

// Task folder sessions keep their turn changes in hidden refs of the repo worktrees; other sessions keep the hidden-repo snapshots.

const ann = AiCallerSchema.parse({ id: "ann" });
let base: string;
let host: IHost;
let sessionId: string;
let seq = 0;

beforeAll(async () => {
  base = mkdtempSync(join(tmpdir(), "turn-ckp-"));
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
});

afterAll(async () => {
  await host.dispose();
  try {
    rmSync(base, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  } catch {
    // a file the OS still holds is a temp file: left for it
  }
});

const call = { caller: ann, get sessionId() { return sessionId; } };

function repo(name = "repo"): string {
  const dir = join(mkdtempSync(join(base, "r-")), name);
  mkdirSync(dir);
  runGit(["init", "-q", "-b", "main"], dir);
  runGit(["config", "user.name", "t"], dir);
  runGit(["config", "user.email", "t@t"], dir);
  writeFileSync(join(dir, "a.txt"), "a0\n");
  runGit(["add", "."], dir);
  runGit(["commit", "-q", "-m", "first"], dir);
  return dir;
}

const put = (dir: string, path: string, text: string): void => writeFileSync(join(dir, path), text);
const next = (): string => `t${(seq += 1)}`;

/** A turn as the host sees it: start, the edit, end. */
function turn(repos: readonly string[], id: string, edit: () => void): number | null {
  checkpointTurnStart(repos, sessionId, id);
  edit();
  return checkpointTurnEnd(repos, sessionId, id);
}

/** A host whose session is in a task folder with these repos (none: not in one), and optionally a snapshot store. */
function hostOf(repos: readonly string[], snapshotsDir?: string, folder: string | null = repos[0] ?? null): TurnChangesHost {
  return Object.create(host, {
    taskFolderRepos: { value: async () => repos },
    snapshots: { value: snapshotsDir === undefined ? null : createTurnSnapshots({ snapshotsDir }) },
    snapshotFolder: { value: async () => folder },
  }) as TurnChangesHost;
}

describe("checkpoints of a task folder", () => {
  test("a repo with no task folder host method has no task folder repos", async () => {
    expect(await taskFolderRepos({}, "s")).toEqual([]);
  });

  test("the first turn takes a base, then each turn one checkpoint", () => {
    const dir = repo();
    const id = next();
    expect(turn([dir], id, () => put(dir, "a.txt", "a1\n"))).toBe(1);
    expect(listCheckpoints({ repo: dir, sessionId }).map((one) => one.turnId)).toEqual([baseSnapshotId(id), id]);
    const id2 = next();
    turn([dir], id2, () => put(dir, "b.txt", "b\n"));
    expect(listCheckpoints({ repo: dir, sessionId }).map((one) => one.turnId)).toEqual([baseSnapshotId(id), id, id2]);
  });

  test("a turn replayed twice makes one checkpoint", () => {
    const dir = repo();
    const id = next();
    turn([dir], id, () => put(dir, "a.txt", "a1\n"));
    checkpointTurnStart([dir], sessionId, id);
    checkpointTurnEnd([dir], sessionId, id);
    expect(listCheckpoints({ repo: dir, sessionId })).toHaveLength(2);
  });

  test("a failing repo never throws", () => {
    expect(() => checkpointTurnStart(["/no/such/folder"], sessionId, next())).not.toThrow();
    expect(checkpointTurnEnd(["/no/such/folder"], sessionId, next())).toBeNull();
  });

  test("a branch switch in a turn shows in the next turn's diff", () => {
    const dir = repo();
    runGit(["checkout", "-q", "-b", "other"], dir);
    put(dir, "other.txt", "o\n");
    runGit(["add", "."], dir);
    runGit(["commit", "-q", "-m", "other"], dir);
    runGit(["checkout", "-q", "main"], dir);
    const one = next();
    const two = next();
    turn([dir], one, () => put(dir, "a.txt", "a1\n"));
    turn([dir], two, () => runGit(["checkout", "-q", "other"], dir));
    const turns = turnChangesFromRefs([dir], sessionId);
    expect(turns.map((one) => one.turnId)).toEqual([one, two]);
    expect(turns[1]?.files.map((file) => [file.path, file.status])).toContainEqual(["other.txt", "added"]);
  });

  test("with two repos the paths start with the repo name", () => {
    const a = repo("front");
    const b = repo("back");
    turn([a, b], next(), () => put(b, "a.txt", "b1\n"));
    const [only] = turnChangesFromRefs([a, b], sessionId);
    expect(only?.files.map((file) => file.path)).toEqual(["back/a.txt"]);
  });
});

describe("the methods", () => {
  const stops: (() => Promise<void>)[] = [];
  afterEach(async () => {
    await Promise.all(stops.splice(0).map((stop) => stop()));
  });

  test("list and diff come from the refs, with no snapshot store", async () => {
    const dir = repo();
    const mine = hostOf([dir]);
    turn([dir], "m1", () => put(dir, "a.txt", "a1\n"));
    expect(await turnChangesList(mine, call)).toEqual({
      turns: [{ turnId: "m1", files: [{ path: "a.txt", status: "modified", added: 1, removed: 1 }], added: 1, removed: 1 }],
    });
    const diff = (await turnChangesDiff(mine, { ...call, turnId: "m1", path: "a.txt" })) as { files: { hunks: { lines: unknown[] }[] }[] };
    expect(diff.files[0]?.hunks[0]?.lines).toEqual([
      { kind: "removed", text: "a0" },
      { kind: "added", text: "a1" },
    ]);
  });

  test("an unknown turn is not found", async () => {
    const dir = repo();
    await expect(turnChangesDiff(hostOf([dir]), { ...call, turnId: "nope" })).rejects.toThrow("no changes recorded");
  });

  test("a session with no task folder reads the snapshots", async () => {
    const dir = join(mkdtempSync(join(base, "s-")), "work");
    mkdirSync(dir);
    const mine = hostOf([], join(dir, "..", "store"), dir);
    await mine.snapshots?.checkpoint(sessionId, dir, baseSnapshotId("s1"));
    put(dir, "f.txt", "x\n");
    await mine.snapshots?.checkpoint(sessionId, dir, "s1");
    const list = (await turnChangesList(mine, call)) as { turns: { turnId: string; files: { path: string }[] }[] };
    expect(list.turns.map((one) => [one.turnId, one.files.map((file) => file.path)])).toEqual([["s1", ["f.txt"]]]);
  });

  test("undo of a task folder session answers off", async () => {
    const dir = repo();
    turn([dir], "u1", () => put(dir, "a.txt", "a1\n"));
    expect(await turnChangesUndo(hostOf([dir]), { ...call, turnId: "u1" })).toEqual({ off: SnapshotOff.NoFolder });
  });

  test("the turn events take the checkpoints and announce the files", async () => {
    const dir = repo();
    const mine = hostOf([dir]);
    const bus = await host.bus();
    stops.push(startTurnSnapshots(mine, bus));
    const id = next();
    const send = (type: string): Promise<void> => bus.publish({ type, source: "test", subject: sessionId, data: { session_id: sessionId, turn_id: id } });
    await send(EventType.TurnStarted);
    for (let i = 0; i < 100 && listCheckpoints({ repo: dir, sessionId }).length === 0; i += 1) {
      await Bun.sleep(50);
    }
    put(dir, "a.txt", "a1\n");
    await send(EventType.TurnEnded);
    for (let i = 0; i < 100 && !listCheckpoints({ repo: dir, sessionId }).some((one) => one.turnId === id); i += 1) {
      await Bun.sleep(50);
    }
    const list = (await turnChangesList(mine, call)) as { turns: { turnId: string }[] };
    expect(list.turns.map((one) => one.turnId)).toContain(id);
    const heard = await bus.read([EventType.TurnChangesRecorded], 0, 50);
    expect(heard.events.map((event) => event.data)).toContainEqual({ session_id: sessionId, turn_id: id, files: 1, tenant: host.tenant });
  });
});
