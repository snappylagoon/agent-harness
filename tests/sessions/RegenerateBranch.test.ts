import { afterAll, beforeAll, describe, expect, test } from "bun:test";

import { MikroUnit } from "@agent-harness/storage/orm/mikro/Unit";
import { startAnswerAgain } from "@agent-harness/sessions/services/SessionRegeneration";
import { seedLongSession } from "../support/LongSession";
import { ScriptedGenerator, answer } from "./SubAgentSupport";
import { ann, freshEnv } from "./ServicesCSupport";

// Regenerate must cost the same on a long session as on a short one: the storage operations are counted.

let operations = 0;
const original = MikroUnit.prototype.use;

beforeAll(() => {
  MikroUnit.prototype.use = function (this: MikroUnit, work: never) {
    operations += 1;
    return original.call(this, work);
  } as typeof original;
});
afterAll(() => {
  MikroUnit.prototype.use = original;
});

async function world(turns: number) {
  const made = await freshEnv(new ScriptedGenerator(answer("x")));
  const ids = await seedLongSession(made.uow, made.session, made.timeline, { turns, calls: 0, outputBytes: 50 });
  await made.uow.commit();
  return { ...made, ids };
}

describe("startAnswerAgain", () => {
  test("the storage operations do not grow with the history (10, 100, 400 turns)", async () => {
    const counts: number[] = [];
    for (const turns of [10, 100, 400]) {
      const made = await world(turns);
      operations = 0;
      const started = await startAnswerAgain(made.env, { caller: ann, sessionId: made.session.id, turnId: made.ids[turns - 1]! });
      counts.push(operations);
      expect(started.sharedTurns).toBe(turns - 1);
    }
    expect(counts[2]! - counts[0]!).toBeLessThanOrEqual(2);
    expect(counts[2]!).toBeLessThanOrEqual(30);
  }, 60_000); // it builds three histories, the biggest of 400 turns: the 5 s default fails on a busy machine

  test.each([
    ["the first turn", 0, 0, null],
    ["a middle turn", 3, 3, 2],
  ] as const)("%s: shares the turns before it", async (_name, index, shared, parentIndex) => {
    const made = await world(6);
    const started = await startAnswerAgain(made.env, { caller: ann, sessionId: made.session.id, turnId: made.ids[index]! });
    expect(started.sharedTurns).toBe(shared);
    expect(started.branchedFromTurnId).toBe(parentIndex === null ? null : made.ids[parentIndex]!);
    expect(await made.uow.timelines.turnCount(started.timeline.id)).toBe(shared + 1);
    expect(JSON.stringify(started.userMessage)).toContain(`Question ${index}`);
  });

  test("the same external_ref twice makes one branch and returns the first", async () => {
    const made = await world(4);
    const input = { caller: ann, sessionId: made.session.id, turnId: made.ids[3]!, externalRef: "client-1", newTimelineId: "tl-client-1" };
    const first = await startAnswerAgain(made.env, input);
    const again = await startAnswerAgain(made.env, input);
    expect([first.replayed, again.replayed]).toEqual([false, true]);
    expect([first.timeline.id, first.turn.externalRef]).toEqual(["tl-client-1", "client-1"]);
    expect([again.timeline.id, again.turn.id, again.sharedTurns]).toEqual([first.timeline.id, first.turn.id, first.sharedTurns]);
    expect((await made.uow.timelines.ofSession(made.session.id)).length).toBe(2);
  });

  test("a taken timeline id is refused and nothing is written", async () => {
    const made = await world(2);
    const refused = startAnswerAgain(made.env, { caller: ann, sessionId: made.session.id, turnId: made.ids[1]!, newTimelineId: made.timeline.id });
    await expect(refused).rejects.toMatchObject({ code: "timeline_exists" });
    expect(await made.uow.turns.inFlight(made.session.id)).toBe(false);
  });
});
