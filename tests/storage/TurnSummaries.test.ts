import { Database } from "bun:sqlite";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, setDefaultTimeout, test } from "bun:test";

import { AiRole, aiMessageFromText } from "@agent-harness/core/Messages";
import {
  SessionTurnState,
  SummaryTrigger,
  TurnCursorKind,
  newSessionSummary,
  sessionMessageOf,
  type TurnSummaryWrite,
} from "@agent-harness/sessions/records/index";
import { openStorage } from "@agent-harness/storage/Storage";
import { fresh, seedSession, seedTurn } from "../db/support";

setDefaultTimeout(30_000);
const dir = mkdtempSync(join(tmpdir(), "agh-turnsum-"));
afterAll(() => {
  try {
    rmSync(dir, { recursive: true, force: true });
  } catch {
  }
});

async function world() {
  const made = fresh();
  const { session, timeline } = await seedSession(made.uow);
  const turn = await seedTurn(made.uow, session, timeline, 0, { state: SessionTurnState.FinalAnswer });
  // Ids in the opposite order of their sequence: the order of a cursor is the sequence.
  for (const [at, id] of ["z-first", "a-second"].entries()) {
    await made.uow.messages.append(sessionMessageOf(turn.id, at, aiMessageFromText(AiRole.USER, id, { id })));
  }
  const write = (part: Pick<TurnSummaryWrite, "summary" | "extraction">): TurnSummaryWrite =>
    ({ turnId: turn.id, timelineId: timeline.id, sessionId: session.id, tenant: session.tenant, ...part });
  const summary = (content: string, throughMessageId: string | null) => write({ summary: { content, producedBy: "m", throughMessageId } });
  return { ...made, session, timeline, turn, write, summary };
}

const upTo = (messageId: string) => ({ kind: TurnCursorKind.Message, messageId }) as const;
const whole = { kind: TurnCursorKind.Turn } as const;

describe("one summary row per turn", () => {
  test.each([
    ["a later message replaces", "z-first", "a-second", "new"],
    ["an earlier message is dropped", "a-second", "z-first", "old"],
    ["the whole turn replaces a partial one", "a-second", null, "new"],
    ["a partial one never replaces the whole turn", null, "a-second", "old"],
    ["the whole turn is never replaced", null, null, "old"],
  ] as const)("%s", async (_name, first, second, kept) => {
    const w = await world();
    await w.uow.summaries.putTurnSummary(w.summary("old", first));
    const out = await w.uow.summaries.putTurnSummary(w.summary("new", second));
    expect(out.summaryStored).toBe(kept === "new");
    expect((await w.uow.summaries.turnSummariesFor([w.turn.id])).map((row) => row.content)).toEqual([kept]);
  });

  test("the summary and the extraction columns move independently", async () => {
    const w = await world();
    await w.uow.summaries.putTurnSummary(w.write({ extraction: { through: upTo("a-second"), memoryIds: ["m1"] } }));
    expect((await w.uow.summaries.turnSummariesFor([w.turn.id]))[0]).toMatchObject({ content: "", extracted: upTo("a-second"), memoryIds: ["m1"] });
    await w.uow.summaries.putTurnSummary(w.summary("gist", null));
    await w.uow.summaries.putTurnSummary(w.write({ extraction: { through: upTo("z-first"), memoryIds: ["m1", "m2"] } }));
    expect((await w.uow.summaries.turnSummariesFor([w.turn.id]))[0]).toMatchObject({
      content: "gist",
      throughMessageId: null,
      extracted: upTo("a-second"),
      memoryIds: ["m1", "m2"],
    });
    await w.uow.summaries.putTurnSummary(w.write({ extraction: { through: whole, memoryIds: [] } }));
    expect((await w.uow.summaries.turnSummariesFor([w.turn.id]))[0]).toMatchObject({ extracted: whole, content: "gist" });
  });

  test("a block of another timeline is found when the turns given hold all it covers", async () => {
    const w = await world();
    const block = newSessionSummary({
      sessionId: w.session.id,
      timelineId: w.timeline.id,
      throughTurnId: w.turn.id,
      revision: 1,
      trigger: SummaryTrigger.Tokens,
      content: "block",
      producedBy: "m",
      coveredTurnIds: [w.turn.id],
      throughMessageId: "z-first",
    });
    await w.uow.summaries.add(block);
    expect(await w.uow.summaries.coveringTurnsOfSession(w.session.id, [w.turn.id, "other"])).toMatchObject([{ id: block.id, throughMessageId: "z-first" }]);
    expect(await w.uow.summaries.coveringTurnsOfSession(w.session.id, ["other"])).toEqual([]);
  });
});

describe.each(["sqlite", "libsql"])("schema version 3 on %s", (scheme) => {
  test("keeps the newest row of each turn", async () => {
    const file = join(dir, `${scheme}.db`).replaceAll("\\", "/");
    const seed = await openStorage(`${scheme}:${file}`, {});
    await seed.createSchema();
    const uow = await seed.unitOfWork();
    const { session, timeline } = await seedSession(uow);
    const turn = await seedTurn(uow, session, timeline, 0, { state: SessionTurnState.FinalAnswer });
    await uow.commit();
    await seed.close();

    // The version 2 shape: one row per turn and timeline, without the new columns.
    const old = new Database(file);
    old.run("drop index uq_session_turn_summaries_turn");
    old.run("drop index ix_session_memories_source_turn");
    old.run("create unique index uq_session_turn_summaries_turn_timeline on session_turn_summaries (turn_id, timeline_id)");
    for (const column of ["through_message_id", "extracted", "memory_ids"]) old.run(`alter table session_turn_summaries drop column ${column}`);
    old.run("insert into session_timelines (id, session_id, branch_reason, created_by, created_at) select 'other', session_id, branch_reason, created_by, created_at from session_timelines limit 1");
    const insert = "insert into session_turn_summaries (id, turn_id, timeline_id, session_id, tenant, content, token_count, replaced_token_count, produced_by, created_at) values (?, ?, ?, ?, 't', ?, 0, 0, 'm', ?)";
    old.run(insert, ["s1", turn.id, timeline.id, session.id, "older", 1]);
    old.run(insert, ["s2", turn.id, "other", session.id, "newer", 2]);
    old.close();

    const upgraded = await openStorage(`${scheme}:${file}`, {});
    await upgraded.createSchema();
    const after = await upgraded.unitOfWork();
    expect(await after.summaries.turnSummariesFor([turn.id])).toMatchObject([{ id: "s2", content: "newer", extracted: null, memoryIds: [] }]);
    await after.commit();
    await upgraded.close();
    const check = new Database(file, { readonly: true });
    const indexes = (check.query("select name from sqlite_master where type = 'index'").all() as { name: string }[]).map((row) => row.name);
    check.close();
    expect(indexes).toEqual(expect.arrayContaining(["uq_session_turn_summaries_turn", "ix_session_memories_source_turn"]));
    expect(indexes).not.toContain("uq_session_turn_summaries_turn_timeline");
  });
});
