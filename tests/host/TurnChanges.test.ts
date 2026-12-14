import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { AiErrorCode } from "@agent-harness/core";
import { AiCallerSchema } from "@agent-harness/core/Caller";
import { EventType } from "@agent-harness/event-bus";
import { createHost } from "@agent-harness/host";
import type { IHost } from "@agent-harness/host";
import { SnapshotOff, baseSnapshotId, createTurnSnapshots } from "@agent-harness/host/Snapshots";
import type { SnapshotOffReason, TurnSnapshots } from "@agent-harness/host/Snapshots";
import { startTurnSnapshots, turnChangesDiff, turnChangesList, turnChangesUndo } from "@agent-harness/host/methods/TurnChanges";
import type { TurnChangesHost } from "@agent-harness/host/methods/TurnChanges";

// `sessions.turn_changes.*` (F6b): the host side. A real host answers who may see and who may run the session; the folder and the snapshots are a temp folder
// and a temp store, never the person's own.

const ann = AiCallerSchema.parse({ id: "ann" });
const bob = AiCallerSchema.parse({ id: "bob" });
let base: string;
let host: IHost;
let sessionId: string;
let seq = 0;

beforeAll(async () => {
  base = mkdtempSync(join(tmpdir(), "turn-chg-"));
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

/** A world: a folder, a snapshot store, and the host's own access checks over them. */
function world(folder: string | null = "work") {
  const dir = mkdtempSync(join(base, "w-"));
  const work = join(dir, "work");
  mkdirSync(work);
  const snapshots: TurnSnapshots = createTurnSnapshots({ snapshotsDir: join(dir, "store") });
  const mine = Object.create(host, {
    snapshots: { value: snapshots },
    snapshotFolder: { value: async () => (folder === null ? null : work) },
  }) as TurnChangesHost;
  const put = (path: string, text: string): void => {
    mkdirSync(join(work, path, ".."), { recursive: true });
    writeFileSync(join(work, path), text);
  };
  const read = (path: string): string | null => (existsSync(join(work, path)) ? readFileSync(join(work, path), "utf8") : null);
  /** A turn: the base snapshot, the edit, the end snapshot. */
  const turn = async (id: string, edit: () => void): Promise<void> => {
    await snapshots.checkpoint(sessionId, work, baseSnapshotId(id));
    edit();
    await snapshots.checkpoint(sessionId, work, id);
  };
  return { dir, work, snapshots, mine, put, read, turn };
}

// read when used: the session is made in beforeAll
const call = { caller: ann, get sessionId() { return sessionId; } };

describe("list and diff", () => {
  test("the list after two turns names each turn's files with their line counts", async () => {
    const w = world();
    w.put("a.txt", "one\ntwo\n");
    await w.turn("t1", () => {
      w.put("a.txt", "one\nTWO\nthree\n");
      w.put("new.txt", "x\n");
    });
    await w.turn("t2", () => rmSync(join(w.work, "new.txt")));
    expect(await turnChangesList(w.mine, call)).toEqual({
      turns: [
        { turnId: "t1", added: 3, removed: 1, files: [{ path: "a.txt", status: "modified", added: 2, removed: 1 }, { path: "new.txt", status: "added", added: 1, removed: 0 }] },
        { turnId: "t2", added: 0, removed: 1, files: [{ path: "new.txt", status: "deleted", added: 0, removed: 1 }] },
      ],
    });
  });

  test("the diff of one file, then of all, is unified hunks", async () => {
    const w = world();
    w.put("a.txt", "one\ntwo\n");
    await w.turn("t1", () => {
      w.put("a.txt", "one\nTWO\n");
      w.put("b.txt", "b\n");
    });
    const one = (await turnChangesDiff(w.mine, { ...call, turnId: "t1", path: "a.txt" })) as { files: readonly { path: string; hunks: readonly { lines: unknown[] }[] }[] };
    expect(one.files.map((file) => file.path)).toEqual(["a.txt"]);
    expect(one.files[0]?.hunks[0]?.lines).toEqual([{ kind: "same", text: "one" }, { kind: "removed", text: "two" }, { kind: "added", text: "TWO" }]);
    const all = (await turnChangesDiff(w.mine, { ...call, turnId: "t1" })) as { files: readonly { path: string }[] };
    expect(all.files.map((file) => file.path)).toEqual(["a.txt", "b.txt"]);
  });

  test("a turn with no snapshot is turn_not_found", async () => {
    const w = world();
    await w.turn("t1", () => undefined);
    await expect(turnChangesDiff(w.mine, { ...call, turnId: "t9" })).rejects.toMatchObject({ code: "turn_not_found" });
  });
});

describe("undo", () => {
  test("the last turn is put back byte for byte: modified, added and deleted files", async () => {
    const w = world();
    w.put("keep.txt", "keep\r\n");
    w.put("edit.txt", "before");
    w.put("gone.txt", "was here");
    await w.turn("t1", () => {
      w.put("edit.txt", "after");
      w.put("deep/dir/made.txt", "made");
      rmSync(join(w.work, "gone.txt"));
    });
    expect(await turnChangesUndo(w.mine, { ...call, turnId: "t1" })).toMatchObject({ undone: expect.any(Array) });
    expect([w.read("keep.txt"), w.read("edit.txt"), w.read("gone.txt"), w.read("deep/dir/made.txt")]).toEqual(["keep\r\n", "before", "was here", null]);
    expect(existsSync(join(w.work, "deep"))).toBe(false);
  });

  test("a file changed since the turn ended refuses the undo and nothing is written", async () => {
    const w = world();
    w.put("a.txt", "a0");
    w.put("b.txt", "b0");
    await w.turn("t1", () => {
      w.put("a.txt", "a1");
      w.put("b.txt", "b1");
    });
    w.put("b.txt", "mine");
    await expect(turnChangesUndo(w.mine, { ...call, turnId: "t1" })).rejects.toMatchObject({ code: AiErrorCode.TurnChangesConflict, detail: { conflicts: ["b.txt"], overlap: [] } });
    expect([w.read("a.txt"), w.read("b.txt")]).toEqual(["a1", "mine"]);
  });

  test("'after' puts back the turn and every later one; without it only the turn", async () => {
    const w = world();
    w.put("a.txt", "a0");
    await w.turn("t1", () => w.put("a.txt", "a1"));
    await w.turn("t2", () => w.put("a.txt", "a2"));
    // t1 alone cannot be undone: the file is not what t1 left
    await expect(turnChangesUndo(w.mine, { ...call, turnId: "t1" })).rejects.toMatchObject({ code: AiErrorCode.TurnChangesConflict });
    await turnChangesUndo(w.mine, { ...call, turnId: "t1", after: true });
    expect(w.read("a.txt")).toBe("a0");
  });

  test("another session working in the same folder refuses", async () => {
    const w = world();
    w.put("a.txt", "a0");
    await w.turn("t1", () => w.put("a.txt", "a1"));
    await w.snapshots.checkpoint("other", w.work, "o1");
    await expect(turnChangesUndo(w.mine, { ...call, turnId: "t1" })).rejects.toMatchObject({ code: AiErrorCode.TurnChangesConflict, detail: { overlap: ["other"] } });
    expect(w.read("a.txt")).toBe("a1");
  });

  test("the undo is audited on the bus", async () => {
    const w = world();
    w.put("a.txt", "a0");
    await w.turn("t1", () => w.put("a.txt", "a1"));
    await turnChangesUndo(w.mine, { ...call, turnId: "t1" });
    const heard = await (await host.bus()).read([EventType.TurnChangesUndone], 0, 10);
    expect(heard.events.map((event) => event.data)).toContainEqual({ session_id: sessionId, turn_id: "t1", after: false, files: 1, caller: "ann", tenant: host.tenant });
  });
});

describe("access and off", () => {
  test("a caller who cannot see the session gets session_not_found, for the list and the undo", async () => {
    const w = world();
    await expect(turnChangesList(w.mine, { caller: bob, sessionId: call.sessionId })).rejects.toMatchObject({ code: "session_not_found" });
    await expect(turnChangesUndo(w.mine, { caller: bob, sessionId: call.sessionId, turnId: "t1" })).rejects.toMatchObject({ code: "session_not_found" });
  });

  test.each<[string, () => TurnChangesHost, SnapshotOffReason]>([
    ["a session with no folder", () => world(null).mine, SnapshotOff.NoFolder],
    ["a host with no snapshots directory", () => Object.create(host, { snapshots: { value: null } }) as TurnChangesHost, SnapshotOff.Disabled],
  ])("%s answers off", async (_name, make, reason) => {
    const mine = make();
    expect(await turnChangesList(mine, call)).toEqual({ off: reason });
    expect(await turnChangesDiff(mine, { ...call, turnId: "t1" })).toEqual({ off: reason });
    expect(await turnChangesUndo(mine, { ...call, turnId: "t1" })).toEqual({ off: reason });
  });
});

describe("the turn events", () => {
  test("a turn's start and end events take its snapshots and announce what it changed", async () => {
    const w = world();
    w.put("a.txt", "a0");
    const bus = await host.bus();
    const stop = startTurnSnapshots(w.mine, bus);
    const turnId = `ev${(seq += 1)}`;
    const send = (type: string): Promise<void> => bus.publish({ type, source: "test", subject: sessionId, data: { session_id: sessionId, turn_id: turnId } });
    await send(EventType.TurnStarted);
    // the start snapshot is taken in the background: the turn's own edits come after it
    for (let i = 0; i < 100 && !(await w.snapshots.list(sessionId)).includes(baseSnapshotId(turnId)); i += 1) {
      await Bun.sleep(50);
    }
    w.put("a.txt", "a1");
    await send(EventType.TurnEnded);
    for (let i = 0; i < 100 && !(await w.snapshots.list(sessionId)).includes(turnId); i += 1) {
      await Bun.sleep(50);
    }
    await stop();
    await w.snapshots.settled(sessionId);
    const list = (await turnChangesList(w.mine, call)) as { turns: readonly { turnId: string; added: number }[] };
    expect(list.turns).toEqual([expect.objectContaining({ turnId, added: 1 })]);
    const heard = await bus.read([EventType.TurnChangesRecorded], 0, 50);
    expect(heard.events.map((event) => event.data)).toContainEqual({ session_id: sessionId, turn_id: turnId, files: 1, tenant: host.tenant });
  });
});
