import { afterAll, beforeAll, describe, expect, setDefaultTimeout, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { AiErrorCode } from "@agent-harness/core";
import { AiCallerSchema } from "@agent-harness/core/Caller";
import { EventType } from "@agent-harness/event-bus";
import { createHost } from "@agent-harness/host";
import type { IHost } from "@agent-harness/host";
import { turnChangesUndo } from "@agent-harness/host/methods/TurnChanges";
import type { TurnChangesHost } from "@agent-harness/host/methods/TurnChanges";
import { checkpointTurnEnd, checkpointTurnStart } from "@agent-harness/host/methods/TurnCheckpoints";
import { RestoreEvent, RestoreState, restoreNext } from "@agent-harness/host/methods/TurnRestore";
import { runGit } from "@agent-harness/plugin-projects";

// The undo of a session in a task folder: by checkpoint ref, all repos checked before one is written.

// each test runs real git processes: slow on a loaded machine
setDefaultTimeout(60_000);

const ann = AiCallerSchema.parse({ id: "ann" });
let base: string;
let host: IHost;
let sessionId: string;
let seq = 0;

beforeAll(async () => {
  base = mkdtempSync(join(tmpdir(), "turn-rst-"));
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

function repo(name = "repo"): string {
  const dir = join(mkdtempSync(join(base, "r-")), name);
  mkdirSync(dir);
  runGit(["init", "-q", "-b", "main"], dir);
  runGit(["config", "core.autocrlf", "false"], dir);
  runGit(["config", "user.name", "t"], dir);
  runGit(["config", "user.email", "t@t"], dir);
  writeFileSync(join(dir, "a.txt"), "a0\n");
  runGit(["add", "."], dir);
  runGit(["commit", "-q", "-m", "first"], dir);
  return dir;
}

const put = (dir: string, path: string, text: string): void => writeFileSync(join(dir, path), text);
const read = (dir: string, path: string): string | null => (existsSync(join(dir, path)) ? readFileSync(join(dir, path), "utf8") : null);

/** A turn as the host sees it: start, the edit, end. */
function turn(repos: readonly string[], edit: () => void): string {
  const id = `r${(seq += 1)}`;
  checkpointTurnStart(repos, sessionId, id);
  edit();
  checkpointTurnEnd(repos, sessionId, id);
  return id;
}

/** A host whose session is in a task folder with these repos (none: not in one); `running` says a turn has not ended. */
function hostOf(repos: readonly string[], running = false): TurnChangesHost {
  return Object.create(host, {
    taskFolderRepos: { value: async () => repos },
    listTurns: { value: async () => ({ items: running ? [{ state: "running" }] : [{ state: "final_answer" }] }) },
  }) as TurnChangesHost;
}

describe("the states of an undo", () => {
  test.each<[RestoreState, RestoreEvent, RestoreState | "illegal"]>([
    [RestoreState.Asked, RestoreEvent.NoTaskFolder, RestoreState.Refused],
    [RestoreState.Asked, RestoreEvent.LaterRunning, RestoreState.Refused],
    [RestoreState.Asked, RestoreEvent.Conflicts, RestoreState.Refused],
    [RestoreState.Asked, RestoreEvent.Clean, RestoreState.Checked],
    [RestoreState.Asked, RestoreEvent.Written, "illegal"],
    [RestoreState.Checked, RestoreEvent.Written, RestoreState.Written],
    [RestoreState.Checked, RestoreEvent.Conflicts, RestoreState.Refused],
    [RestoreState.Checked, RestoreEvent.Clean, "illegal"],
    [RestoreState.Written, RestoreEvent.Written, "illegal"],
    [RestoreState.Refused, RestoreEvent.Clean, "illegal"],
  ])("%s on %s gives %s", (state, event, expected) => {
    if (expected === "illegal") {
      expect(() => restoreNext(state, event)).toThrow("not legal");
    } else {
      expect(restoreNext(state, event)).toBe(expected);
    }
  });
});

describe("the refusals", () => {
  test("a session with no task folder gets task_folder_required with empty details", async () => {
    await expect(turnChangesUndo(hostOf([]), { ...call, turnId: "t1" })).rejects.toMatchObject({ code: AiErrorCode.TaskFolderRequired, detail: {} });
  });

  test("a turn still running refuses and nothing is written", async () => {
    const dir = repo();
    const id = turn([dir], () => put(dir, "a.txt", "a1\n"));
    await expect(turnChangesUndo(hostOf([dir], true), { ...call, turnId: id })).rejects.toMatchObject({ code: AiErrorCode.TurnChangesConflict, detail: { conflicts: [], overlap: [] } });
    expect(read(dir, "a.txt")).toBe("a1\n");
  });

  test("an unknown turn is turn_not_found", async () => {
    const dir = repo();
    turn([dir], () => put(dir, "a.txt", "a1\n"));
    await expect(turnChangesUndo(hostOf([dir]), { ...call, turnId: "nope" })).rejects.toMatchObject({ code: "turn_not_found" });
  });

  test("a file changed in one repo since refuses and nothing is written in any repo", async () => {
    const front = repo("front");
    const back = repo("back");
    const id = turn([front, back], () => {
      put(front, "a.txt", "f1\n");
      put(back, "a.txt", "b1\n");
    });
    put(back, "a.txt", "mine\n");
    await expect(turnChangesUndo(hostOf([front, back]), { ...call, turnId: id })).rejects.toMatchObject({
      code: AiErrorCode.TurnChangesConflict,
      detail: { conflicts: ["back/a.txt"], overlap: [] },
    });
    expect([read(front, "a.txt"), read(back, "a.txt")]).toEqual(["f1\n", "mine\n"]);
  });
});

describe("the restore", () => {
  test("a turn goes back in every repo, modified, added and deleted files, and is audited", async () => {
    const front = repo("front");
    const back = repo("back");
    put(back, "gone.txt", "was here\n");
    runGit(["add", "."], back);
    runGit(["commit", "-q", "-m", "gone"], back);
    const id = turn([front, back], () => {
      put(front, "a.txt", "f1\n");
      put(front, "new.txt", "n\n");
      rmSync(join(back, "gone.txt"));
    });
    const answer = await turnChangesUndo(hostOf([front, back]), { ...call, turnId: id });
    expect([...answer.undone].map((file) => [file.path, file.status]).sort()).toEqual([["back/gone.txt", "deleted"], ["front/a.txt", "modified"], ["front/new.txt", "added"]]);
    expect([read(front, "a.txt"), read(front, "new.txt"), read(back, "gone.txt")]).toEqual(["a0\n", null, "was here\n"]);
    const heard = await (await host.bus()).read([EventType.TurnChangesUndone], 0, 50);
    expect(heard.events.map((event) => event.data)).toContainEqual({ session_id: sessionId, turn_id: id, after: false, files: 3, caller: "ann", tenant: host.tenant });
  });

  test("'after' puts back the turn and the later ones; without it the first turn alone is refused", async () => {
    const dir = repo();
    const one = turn([dir], () => put(dir, "a.txt", "a1\n"));
    turn([dir], () => put(dir, "a.txt", "a2\n"));
    // the file is not what the first turn left
    await expect(turnChangesUndo(hostOf([dir]), { ...call, turnId: one })).rejects.toMatchObject({ code: AiErrorCode.TurnChangesConflict });
    await turnChangesUndo(hostOf([dir]), { ...call, turnId: one, after: true });
    expect(read(dir, "a.txt")).toBe("a0\n");
  });
});
