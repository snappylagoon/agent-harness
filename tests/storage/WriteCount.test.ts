import { describe, expect, test } from "bun:test";

import { AiJobState } from "@agent-harness/agent/tools/Jobs";
import { SessionTurnState, TurnEventKind, newSessionJob } from "@agent-harness/sessions/records/index";
import { hasReturning, isPlainWrite } from "@agent-harness/storage/orm/mikro/WriteCount";
import { openStorage } from "@agent-harness/storage/Storage";
import type { MikroStorage } from "@agent-harness/storage/orm/mikro/Storage";
import { START, fresh, seedSession, seedTurn } from "../db/support";

describe("the SQL of a write: its own RETURNING clause, not a quoted value", () => {
  test.each([
    ["update `session_turns` set `a` = 1 where `id` = 'x'", false],
    ["update `session_turns` set `a` = 1 where `id` = 'x' returning `started_at`", true],
    ["update `session_turns` set `m` = 'the call is returning 3 rows' where `id` = 'x'", false],
    ["update `session_turns` set `m` = 'it''s returning' where `id` = 'x'", false],
    ["update `jobs` set `returning` = 1 where `id` = 'x'", false],
  ])("%s has a clause: %p", (sql, clause) => {
    expect(hasReturning(sql)).toBe(clause);
    expect(isPlainWrite(sql)).toBe(!clause);
  });
});

describe("a write that stores the text ' returning ' is counted as the one row it changed", () => {
  const text = "the function ends by returning the parsed value";

  test("a turn end (move)", async () => {
    const { uow } = fresh();
    const { session, timeline } = await seedSession(uow);
    const turn = await seedTurn(uow, session, timeline, 1, { state: SessionTurnState.Running });
    await uow.commit();
    turn.metadata = { note: text };
    expect(await uow.turns.move(turn, { kind: TurnEventKind.End, to: SessionTurnState.FinalAnswer })).toBe(true);
    await uow.commit();
    expect(await uow.turns.get(turn.id)).toMatchObject({ state: SessionTurnState.FinalAnswer, metadata: { note: text } });
  });

  test("a job end (finish)", async () => {
    const { uow } = fresh();
    const { session, timeline } = await seedSession(uow);
    const turn = await seedTurn(uow, session, timeline, 1, { state: SessionTurnState.Running });
    const job = newSessionJob({ sessionId: session.id, turnId: turn.id, callId: "c1", tool: "run_tests", startedAt: START });
    await uow.jobs.add(job);
    await uow.commit();
    expect(await uow.jobs.finish(job.id, { state: AiJobState.Succeeded, output: text, at: START })).toBe(true);
    await uow.commit();
    expect(await uow.jobs.get(job.id)).toMatchObject({ state: AiJobState.Succeeded, output: text });
  });
});

test("libSQL reuses a bound SQL template with different scalar and blob values", async () => {
  await using storage = await openStorage("libsql::memory:") as MikroStorage;
  const connection = storage.mikro.em.getConnection();
  await connection.execute("create table bindings (id text primary key, at integer, flag integer, bytes blob)");
  const template = "insert into bindings values (?, ?, ?, ?)";
  const client = await connection.getNativeClient() as { prepare(sql: string): unknown };
  const prepare = client.prepare.bind(client);
  const inserts: string[] = [];
  client.prepare = sql => {
    if (sql.startsWith("insert into bindings")) inserts.push(sql);
    return prepare(sql);
  };
  for (const [id, flag] of [["first ' returning ?", true], ["second", false]] as const) {
    await connection.execute(template, [id, START, flag, Buffer.from(id)], "run");
    const row = await connection.execute("select id, at, flag, hex(bytes) as bytes from bindings where id = ?", [id], "get");
    expect(row as unknown).toEqual({ id, at: START.getTime(), flag: Number(flag), bytes: Buffer.from(id).toString("hex").toUpperCase() });
  }
  expect(inserts).toEqual([template]);
});
