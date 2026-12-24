import { describe, expect, test } from "bun:test";
import { SessionTurnState, newSession, newSessionTimeline, newSessionTurn, newSessionType } from "@agent-harness/sessions";
import { openStorage } from "@agent-harness/storage/Storage";
import type { MikroStorage } from "@agent-harness/storage/orm/mikro/Storage";
import { REDUNDANT_INDEXES } from "@agent-harness/storage/orm/mikro/Migrations";
import { readSchemaVersion } from "@agent-harness/storage/orm/mikro/SchemaVersion";

type Connection = { execute<T = unknown>(sql: string): Promise<T> };

async function openWithTurns(count: number) {
  const storage = await openStorage("libsql::memory:");
  await storage.createSchema();
  const unit = await storage.unitOfWork();
  await unit.sessionTypes.add(newSessionType({ code: "chat", name: "Chat" }));
  const session = newSession({ agentRef: "agent", sessionType: "chat", ownerId: "ann" });
  await unit.sessions.add(session);
  const timeline = newSessionTimeline({ sessionId: session.id });
  await unit.timelines.add(timeline);
  const turns = [];
  for (let n = 0; n < count; n += 1) {
    const turn = newSessionTurn({ sessionId: session.id, originTimelineId: timeline.id, depth: n + 1, state: SessionTurnState.FinalAnswer });
    await unit.turns.add(turn);
    turns.push(turn.id);
  }
  await unit.commit();
  return { storage, turns, connection: (storage as MikroStorage).mikro.em.getConnection() as unknown as Connection };
}

const names = async (connection: Connection, type: string): Promise<string[]> =>
  (await connection.execute<{ name: string }[]>(`select name from sqlite_master where type = '${type}'`)).map((row) => row.name);

describe("the applied seq lives on the turn row", () => {
  test("a legacy database keeps the highest seq per turn, loses the table and the redundant indexes, and migrates once", async () => {
    const { storage, turns, connection } = await openWithTurns(3);
    try {
      await connection.execute("create table session_applied_events (turn_id text not null, seq integer not null, kind text, applied_at integer, primary key (turn_id, seq))");
      for (const [turn, seq] of [[turns[0], 1], [turns[0], 2], [turns[0], 5], [turns[1], 3]] as const) {
        await connection.execute(`insert into session_applied_events (turn_id, seq, kind, applied_at) values ('${turn}', ${seq}, 'x', 0)`);
      }
      await connection.execute("update session_turns set last_applied_seq = 0");
      await connection.execute("create index session_messages_turn_id_index on session_messages (turn_id)");
      await connection.execute("create index session_tool_calls_turn_id_index on session_tool_calls (turn_id)");
      await connection.execute("create index session_requests_session_id_index on session_requests (session_id)");
      await connection.execute("create index session_jobs_session_id_index on session_jobs (session_id)");
      await connection.execute("delete from schema_version");
      await connection.execute("insert into schema_version (version, build_id, applied_at) values (1, null, 'x')");

      await storage.createSchema();

      const read = await storage.unitOfWork();
      expect(await Promise.all(turns.map((id) => read.events.last(id)))).toEqual([5, 3, 0]);
      await read.commit();
      expect(await names(connection, "table")).not.toContain("session_applied_events");
      for (const name of REDUNDANT_INDEXES) expect(await names(connection, "index")).not.toContain(name);
      expect(await readSchemaVersion(connection)).toBe(2);

      const before = await connection.execute<unknown[]>("select * from session_turns order by id");
      await storage.createSchema();
      expect(await connection.execute<unknown[]>("select * from session_turns order by id")).toEqual(before);
    } finally {
      await storage.close();
    }
  });

  test("the event fence ignores a repeated or older seq and never lowers", async () => {
    const { storage, turns } = await openWithTurns(2);
    try {
      const unit = await storage.unitOfWork();
      for (const seq of [1, 2, 3, 2]) await unit.events.mark(turns[0]!, seq, "e");
      expect(await Promise.all([1, 2, 3, 4].map((seq) => unit.events.applied(turns[0]!, seq)))).toEqual([true, true, true, false]);
      expect(await unit.events.last(turns[0]!)).toBe(3);
      expect(await unit.events.last(turns[1]!)).toBe(0);
      await unit.commit();
    } finally {
      await storage.close();
    }
  });
});

describe("each dropped index is covered by another one", () => {
  const cases = [
    { dropped: "session_messages_turn_id_index", query: "select * from session_messages where turn_id = 't'", covering: "uq_session_messages_sequence|sqlite_autoindex_session_messages_1" },
    { dropped: "session_tool_calls_turn_id_index", query: "select * from session_tool_calls where turn_id = 't'", covering: "sqlite_autoindex_session_tool_calls_1|session_tool_calls_turn_id_repair_of_index" },
    { dropped: "session_requests_session_id_index", query: "select * from session_requests where session_id = 's'", covering: "ix_session_requests_queue|uq_session_requests_seq|ux_session_requests_key" },
    { dropped: "session_jobs_session_id_index", query: "select * from session_jobs where session_id = 's'", covering: "ix_session_jobs_session_id" },
  ];

  test.each(cases)("$dropped: the plan of its query names a covering index", async ({ dropped, query, covering }) => {
    const { storage, connection } = await openWithTurns(0);
    try {
      expect(await names(connection, "index")).not.toContain(dropped);
      const plan = (await connection.execute<{ detail: string }[]>(`explain query plan ${query}`)).map((row) => row.detail).join("\n");
      expect(plan).toMatch(new RegExp(`USING (COVERING )?INDEX (${covering})`));
      expect(plan).not.toContain(dropped);
    } finally {
      await storage.close();
    }
  });

  test("the unique and primary key constraints are still there", async () => {
    const { storage, connection } = await openWithTurns(0);
    try {
      const indexes = await names(connection, "index");
      expect(indexes).toEqual(expect.arrayContaining(["uq_session_messages_sequence", "sqlite_autoindex_session_messages_1", "sqlite_autoindex_session_tool_calls_1", "uq_session_requests_seq"]));
    } finally {
      await storage.close();
    }
  });
});
