import { describe, expect, test } from "bun:test";

import { SessionState } from "@agent-harness/sessions";
import type { ISessionUnitOfWork, Session } from "@agent-harness/sessions";
import { ProjectBindings, loadBinding, writerOf } from "@agent-harness/host/ProjectBinding";
import { mustRefuseWrite, taskFolderWriter } from "@agent-harness/host/TaskFolderWriter";

// One writer per task folder: the earliest bound session that is not closed.

const at = (n: number): Date => new Date(2026, 0, n);

describe("taskFolderWriter", () => {
  test.each([
    ["one candidate", [{ sessionId: "a", createdAt: at(1), closed: false }], "a"],
    ["two: the earlier wins", [{ sessionId: "b", createdAt: at(2), closed: false }, { sessionId: "a", createdAt: at(1), closed: false }], "a"],
    ["a null createdAt sorts last", [{ sessionId: "a", createdAt: null, closed: false }, { sessionId: "b", createdAt: at(5), closed: false }], "b"],
    ["the id breaks a tie", [{ sessionId: "b", createdAt: at(1), closed: false }, { sessionId: "a", createdAt: at(1), closed: false }], "a"],
    ["the id breaks a tie of nulls", [{ sessionId: "b", createdAt: null, closed: false }, { sessionId: "a", createdAt: null, closed: false }], "a"],
    ["a closed writer: the next one", [{ sessionId: "a", createdAt: at(1), closed: true }, { sessionId: "b", createdAt: at(2), closed: false }], "b"],
    ["all closed", [{ sessionId: "a", createdAt: at(1), closed: true }], null],
    ["empty", [], null],
  ])("%s", (_name, candidates, expected) => {
    expect(taskFolderWriter(candidates)).toBe(expected);
  });
});

describe("mustRefuseWrite", () => {
  test.each([
    ["no writer", "a", null, false],
    ["the writer itself", "a", "a", false],
    ["another session", "b", "a", true],
  ])("%s", (_name, sessionId, writerId, expected) => {
    expect(mustRefuseWrite(sessionId, writerId)).toBe(expected);
  });
});

type Row = { id: string; createdAt: Date | null; state: SessionState; workspace: string | null };

/** A unit of work that holds the sessions of one project; only the reads `loadBinding` makes. */
function fakeUow(rows: Row[]): ISessionUnitOfWork {
  const project = { id: "p1", name: "Shop", kind: "code", rootPath: "/nonexistent/shop" };
  return {
    sessionProjects: {
      get: async (id: string) => {
        const row = rows.find((one) => one.id === id);
        return row === undefined ? null : { sessionId: id, projectId: "p1", workspace: row.workspace };
      },
      listByProject: async () => rows.map((row) => ({ sessionId: row.id, projectId: "p1", workspace: row.workspace })),
    },
    projects: { get: async () => project, listRepos: async () => [] },
    sessions: { get: async (id: string) => rows.find((one) => one.id === id) ?? null },
  } as unknown as ISessionUnitOfWork;
}

const sessionOf = (row: Row): Session => ({ ...row, tenant: "t" }) as unknown as Session;
const ctx = (sessionId: string) => ({ conversationId: "c", sessionId, caller: null });

describe("writerOf (the writer sessions.project.get answers)", () => {
  const row = (id: string, day: number, state: SessionState, workspace: string | null = "fix-1"): Row => ({ id, createdAt: at(day), state, workspace });
  test.each([
    ["one session: itself", [row("s1", 1, SessionState.Active)], "s1"],
    ["two sessions: the earlier one", [row("s2", 2, SessionState.Active), row("s1", 1, SessionState.Active)], "s1"],
    ["the earlier one closed: the later one", [row("s1", 1, SessionState.Closed), row("s2", 2, SessionState.Active)], "s2"],
    ["another task folder does not count", [row("s1", 1, SessionState.Active, "other"), row("s2", 2, SessionState.Active)], "s2"],
    ["all closed: none", [row("s1", 1, SessionState.Closed)], null],
  ])("%s", async (_name, rows, expected) => {
    expect(await writerOf(fakeUow(rows), "p1", "fix-1")).toBe(expected);
  });
});

describe("the write refusal of a bound session", () => {
  const first: Row = { id: "s1", createdAt: at(1), state: SessionState.Active, workspace: "fix-1" };
  const second: Row = { id: "s2", createdAt: at(2), state: SessionState.Active, workspace: "fix-1" };
  const third: Row = { id: "s3", createdAt: at(3), state: SessionState.Active, workspace: "fix-1" };

  async function open(rows: Row[]) {
    const uow = fakeUow(rows);
    const bindings = new ProjectBindings();
    bindings.attach((session) => loadBinding(uow, session));
    const refresh = async () => {
      for (const row of rows) {
        await bindings.refresh(sessionOf(row));
      }
    };
    await refresh();
    return { bindings, refresh };
  }

  test("the first bound session writes", async () => {
    const { bindings } = await open([first, second]);
    expect(bindings.writeRefusalOf(ctx("s1"))).toBeNull();
  });

  test("the second is refused and names the first", async () => {
    const { bindings } = await open([first, second]);
    expect(bindings.writeRefusalOf(ctx("s2"))).toBe("s1");
  });

  test("the second still has its binding and folder (the hook governs writes only)", async () => {
    const { bindings } = await open([first, second]);
    expect(bindings.get("s2")?.writer).toBe("s1");
    expect(bindings.folderOf(ctx("s2"))).toBe(bindings.folderOf(ctx("s1")));
  });

  test("a session with no task folder is never refused", async () => {
    const { bindings } = await open([first, { ...second, workspace: null }]);
    expect(bindings.writeRefusalOf(ctx("s2"))).toBeNull();
    expect(bindings.writeRefusalOf({ conversationId: null, sessionId: null, caller: null })).toBeNull();
  });

  test("a closed writer frees the slot at the next refresh", async () => {
    const rows = [{ ...first }, { ...second }];
    const { bindings, refresh } = await open(rows);
    rows[0]!.state = SessionState.Closed;
    expect(bindings.writeRefusalOf(ctx("s2"))).toBe("s1");
    await refresh();
    expect(bindings.writeRefusalOf(ctx("s2"))).toBeNull();
  });

  test("three sessions: the slot moves to the second, the third stays refused", async () => {
    const rows = [{ ...first }, { ...second }, { ...third }];
    const { bindings, refresh } = await open(rows);
    expect(["s1", "s2", "s3"].map((id) => bindings.writeRefusalOf(ctx(id)))).toEqual([null, "s1", "s1"]);
    rows[0]!.state = SessionState.Closed;
    await refresh();
    expect(["s2", "s3"].map((id) => bindings.writeRefusalOf(ctx(id)))).toEqual([null, "s2"]);
  });
});
