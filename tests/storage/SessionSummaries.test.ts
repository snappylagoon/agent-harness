import { describe, expect, test } from "bun:test";

import { SessionTurnState, SummaryTrigger, newSessionSummary } from "@agent-harness/sessions/records/index";
import { fresh, seedSession, seedTurn } from "../db/support";

async function world() {
  const made = fresh();
  const { session, timeline } = await seedSession(made.uow);
  const turns = [await seedTurn(made.uow, session, timeline, 0, { state: SessionTurnState.FinalAnswer }), await seedTurn(made.uow, session, timeline, 1, { state: SessionTurnState.FinalAnswer }), await seedTurn(made.uow, session, timeline, 2, { state: SessionTurnState.FinalAnswer })];
  await made.uow.commit();
  const make = (revision: number, covered: number[]) =>
    newSessionSummary({
      sessionId: session.id,
      timelineId: timeline.id,
      throughTurnId: turns[Math.max(...covered)]!.id,
      revision,
      trigger: SummaryTrigger.Cadence,
      content: `rev ${revision}`,
      producedBy: "test",
      coveredTurnIds: covered.map((at) => turns[at]!.id),
      kept: { messages: 3 },
      skills: ["review"],
    });
  return { ...made, session, timeline, turns, make };
}

describe("session summary checkpoints", () => {
  test("the new fields round trip", async () => {
    const w = await world();
    const one = w.make(1, [0, 1]);
    await w.uow.summaries.add(one);
    await w.uow.commit();
    expect(await w.uow.summaries.latest(w.session.id, w.timeline.id)).toMatchObject({
      id: one.id,
      trigger: "cadence",
      coveredTurnIds: one.coveredTurnIds,
      kept: { messages: 3 },
      skills: ["review"],
    });
  });

  test("a row stored without the new columns reads back with empty defaults", async () => {
    const w = await world();
    const old = { ...w.make(1, [0]), coveredTurnIds: undefined, kept: undefined, skills: undefined } as never;
    await w.uow.summaries.add(old);
    await w.uow.commit();
    expect(await w.uow.summaries.latest(w.session.id, w.timeline.id)).toMatchObject({ coveredTurnIds: [], kept: { messages: 0 }, skills: [] });
  });

  test.each([
    ["all turns active: every checkpoint, newest first", [0, 1, 2], [2, 1]],
    ["turn 2 not active: the checkpoint over it is left out", [0, 1], [1]],
    ["only turn 0 active: none", [0], []],
    ["no active turns: none", [], []],
  ] as const)("coveringTurns: %s", async (_name, active, revisions) => {
    const w = await world();
    await w.uow.summaries.add(w.make(1, [0, 1]));
    await w.uow.summaries.add(w.make(2, [0, 1, 2]));
    await w.uow.commit();
    const found = await w.uow.summaries.coveringTurns(w.session.id, w.timeline.id, active.map((at) => w.turns[at]!.id));
    expect(found.map((one) => one.revision)).toEqual([...revisions].sort((a, b) => b - a));
  });
});
