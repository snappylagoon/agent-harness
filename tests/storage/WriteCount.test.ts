import { describe, expect, test } from "bun:test";

import { AiJobState } from "@agent-harness/agent/tools/Jobs";
import { SessionTurnState, TurnEventKind, newSessionJob } from "@agent-harness/sessions/records/index";
import { hasReturning, isPlainWrite } from "@agent-harness/storage/orm/mikro/WriteCount";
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
