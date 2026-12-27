import { afterAll, afterEach, beforeAll, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { AiCallerSchema } from "@agent-harness/core/Caller";
import { EventType } from "@agent-harness/event-bus";
import { createHost } from "@agent-harness/host";
import type { IHost } from "@agent-harness/host";
import { baseSnapshotId, createTurnSnapshots } from "@agent-harness/host/Snapshots";
import { startTurnSnapshots, turnChangesDiff, turnChangesList, turnChangesUndo } from "@agent-harness/host/methods/TurnChanges";
import type { TurnChangesHost } from "@agent-harness/host/methods/TurnChanges";
import { CheckpointStats, checkpointTurnEnd, RepoMode, checkpointTurnStart, removeTurnCheckpoints, taskFolderRepos, turnChangesFromRefs } from "@agent-harness/host/methods/TurnCheckpoints";
import { listCheckpoints, runGit } from "@agent-harness/plugin-projects";


test("six readers share immutable checkpoint ranges and retry failed comparisons", async () => {
  const cache = new CheckpointStats();
  let diffs = 0;
  let revision = "a";
  const run = (args: readonly string[]) => {
    if (args[0] === "for-each-ref") return Array.from({ length: 60 }, (_, i) =>
      args[2]! + (2*i+1) + "\tbase" + i + "\tagha checkpoint s t" + i + "%2Ebase\n" +
      args[2]! + (2*i+2) + "\t" + (i === 0 ? revision : "end") + i + "\tagha checkpoint s t" + i + "\n").join("");
    diffs++;
    if (revision === "failed") throw new Error("temporary");
    return "";
  };
  const recent = await turnChangesFromRefs(["repo"], "s", { run, turnIds: new Set(["t58", "t59"]) });
  expect(recent.map(turn => turn.turnId)).toEqual(["t58", "t59"]);
  expect(diffs).toBe(1);
  diffs = 0;
  const read = () => turnChangesFromRefs(["repo"], "s", { cache, run });
  const results = await Promise.all(Array.from({ length: 6 }, read));
  expect(results[0]).toHaveLength(60);
  expect(diffs).toBe(2);
  await read();
  expect(diffs).toBe(2);
  revision = "failed";
  await read();
  await read();
  expect(diffs).toBe(4);
  revision = "b";
  await read();
  expect(diffs).toBe(5);
});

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

async function turn(repos: readonly string[], id: string, edit: () => void): Promise<number | null> {
  await checkpointTurnStart(repos, sessionId, id);
  edit();
  return await checkpointTurnEnd(repos, sessionId, id);
}

/** `inPlace`: no task folder, the repos are linked ones the agent edits where they are. */
function hostOf(repos: readonly string[], snapshotsDir?: string, folder: string | null = repos[0] ?? null, inPlace = false): TurnChangesHost {
  return Object.create(host, {
    taskFolderRepos: { value: async () => (inPlace ? [] : repos) },
    trackedRepos: { value: async () => ({ mode: inPlace ? RepoMode.InPlace : RepoMode.Worktree, repos }) },
    snapshots: { value: snapshotsDir === undefined ? null : createTurnSnapshots({ snapshotsDir }) },
    snapshotFolder: { value: async () => folder },
  }) as TurnChangesHost;
}

describe("checkpoints of a task folder", () => {
  test("a repo with no task folder host method has no task folder repos", async () => {
    expect(await taskFolderRepos({}, "s")).toEqual([]);
  });

  test("the first turn takes a base, then each turn one checkpoint", async () => {
    const dir = repo();
    const id = next();
    expect(await turn([dir], id, () => put(dir, "a.txt", "a1\n"))).toBe(1);
    expect((await listCheckpoints({ repo: dir, sessionId })).map((one) => one.turnId)).toEqual([baseSnapshotId(id), id]);
    const id2 = next();
    await turn([dir], id2, () => put(dir, "b.txt", "b\n"));
    expect((await listCheckpoints({ repo: dir, sessionId })).map((one) => one.turnId)).toEqual([baseSnapshotId(id), id, id2]);
  });

  test("a turn replayed twice makes one checkpoint", async () => {
    const dir = repo();
    const id = next();
    await turn([dir], id, () => put(dir, "a.txt", "a1\n"));
    await checkpointTurnStart([dir], sessionId, id);
    await checkpointTurnEnd([dir], sessionId, id);
    expect(await listCheckpoints({ repo: dir, sessionId })).toHaveLength(2);
  });

  test("removing the checkpoints of a session leaves no ref behind", async () => {
    const dir = repo();
    await turn([dir], next(), () => put(dir, "a.txt", "a1\n"));
    await removeTurnCheckpoints([dir, "/no/such/folder"], sessionId);
    expect(await listCheckpoints({ repo: dir, sessionId })).toEqual([]);
  });

  test("a failing repo never throws", async () => {
    await expect(checkpointTurnStart(["/no/such/folder"], sessionId, next())).resolves.toBeUndefined();
    expect(await checkpointTurnEnd(["/no/such/folder"], sessionId, next())).toBeNull();
  });

  test("a branch switch in a turn shows in the next turn's diff", async () => {
    const dir = repo();
    runGit(["checkout", "-q", "-b", "other"], dir);
    put(dir, "other.txt", "o\n");
    runGit(["add", "."], dir);
    runGit(["commit", "-q", "-m", "other"], dir);
    runGit(["checkout", "-q", "main"], dir);
    const one = next();
    const two = next();
    await turn([dir], one, () => put(dir, "a.txt", "a1\n"));
    await turn([dir], two, () => runGit(["checkout", "-q", "other"], dir));
    const turns = await turnChangesFromRefs([dir], sessionId);
    expect(turns.map((one) => one.turnId)).toEqual([one, two]);
    expect(turns[1]?.files.map((file) => [file.path, file.status])).toContainEqual(["other.txt", "added"]);
  });

  test("with two repos the paths start with the repo name", async () => {
    const a = repo("front");
    const b = repo("back");
    await turn([a, b], next(), () => put(b, "a.txt", "b1\n"));
    const [only] = await turnChangesFromRefs([a, b], sessionId);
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
    await turn([dir], "m1", () => put(dir, "a.txt", "a1\n"));
    expect(await turnChangesList(mine, call)).toEqual({
      turns: [{ turnId: "m1", files: [{ path: "a.txt", status: "modified", added: 1, removed: 1 }], added: 1, removed: 1 }],
    });
    const diff = (await turnChangesDiff(mine, { ...call, turnId: "m1", path: "a.txt" })) as unknown as { files: { hunks: { lines: unknown[] }[] }[] };
    expect(diff.files[0]?.hunks[0]?.lines).toEqual([
      { kind: "removed", text: "a0" },
      { kind: "added", text: "a1" },
    ]);
  });

  test("an unknown turn is not found", async () => {
    const dir = repo();
    (await expect(turnChangesDiff(hostOf([dir]), { ...call, turnId: "nope" }))).rejects.toThrow("no changes recorded");
  });

  test("a session with no task folder reads the snapshots", async () => {
    const dir = join(mkdtempSync(join(base, "s-")), "work");
    mkdirSync(dir);
    const mine = hostOf([], join(dir, "..", "store"), dir);
    await mine.snapshots?.checkpoint(sessionId, dir, baseSnapshotId("s1"));
    put(dir, "f.txt", "x\n");
    await mine.snapshots?.checkpoint(sessionId, dir, "s1");
    const list = (await turnChangesList(mine, call)) as unknown as { turns: { turnId: string; files: { path: string }[] }[] };
    expect(list.turns.map((one) => [one.turnId, one.files.map((file) => file.path)])).toEqual([["s1", ["f.txt"]]]);
  });

  test("the turn events take the checkpoints and announce the files", async () => {
    const dir = repo();
    const mine = hostOf([dir]);
    const bus = await host.bus();
    stops.push(await startTurnSnapshots(mine, bus));
    const id = next();
    const send = (type: string): Promise<void> => bus.publish({ type, source: "test", subject: sessionId, data: { session_id: sessionId, turn_id: id } });
    await send(EventType.TurnStarted);
    for (let i = 0; i < 100 && (await listCheckpoints({ repo: dir, sessionId })).length === 0; i += 1) {
      await Bun.sleep(50);
    }
    put(dir, "a.txt", "a1\n");
    await send(EventType.TurnEnded);
    for (let i = 0; i < 100 && !(await bus.read([EventType.TurnChangesRecorded], 0, 100)).events.some(event => event.data["turn_id"] === id); i += 1) {
      await Bun.sleep(50);
    }
    const list = (await turnChangesList(mine, call)) as unknown as { turns: { turnId: string }[] };
    expect(list.turns.map((one) => one.turnId)).toContain(id);
    const heard = await bus.read([EventType.TurnChangesRecorded], 0, 50);
    expect(heard.events.map((event) => event.data)).toContainEqual({ session_id: sessionId, turn_id: id, files: 1, tenant: host.tenant });
  });

  describe("a linked repo edited in place", () => {
    const events = async (mine: TurnChangesHost, dir: string, id: string, edit: () => void): Promise<void> => {
      const bus = await host.bus();
      const send = (type: string): Promise<void> => bus.publish({ type, source: "test", subject: sessionId, data: { session_id: sessionId, turn_id: id } });
      await send(EventType.TurnStarted);
      for (let i = 0; i < 100 && !(await listCheckpoints({ repo: dir, sessionId })).some((one) => one.turnId === baseSnapshotId(id)); i += 1) {
        await Bun.sleep(50);
      }
      edit();
      await send(EventType.TurnEnded);
      for (let i = 0; i < 100 && !(await bus.read([EventType.TurnChangesRecorded], 0, 100)).events.some(event => event.data["turn_id"] === id); i += 1) {
        await Bun.sleep(50);
      }
      void mine;
    };

    test("each turn takes its own base, so what the person changed between turns is not the turn's", async () => {
      const dir = repo();
      const mine = hostOf([dir], undefined, dir, true);
      const bus = await host.bus();
      stops.push(await startTurnSnapshots(mine, bus));
      const first = next();
      await events(mine, dir, first, () => put(dir, "agent1.txt", "1\n"));
      put(dir, "mine.txt", "typed by the person\n");
      const second = next();
      await events(mine, dir, second, () => put(dir, "agent2.txt", "2\n"));
      const list = (await turnChangesList(mine, call)) as unknown as { turns: { turnId: string; files: { path: string }[] }[] };
      expect(list.turns.map((one) => [one.turnId, one.files.map((file) => file.path)])).toEqual([[first, ["agent1.txt"]], [second, ["agent2.txt"]]]);
    }, 20000);

    test("it is view-only: undo is refused with task_folder_required", async () => {
      const dir = repo();
      const mine = hostOf([dir], undefined, dir, true);
      await turn([dir], "ip1", () => put(dir, "a.txt", "a1\n"));
      (await expect(turnChangesUndo(mine, { ...call, turnId: "ip1" }))).rejects.toMatchObject({ code: "task_folder_required" });
      expect(Bun.file(join(dir, "a.txt")).size).toBe(3);
    }, 20000);
  });
});
