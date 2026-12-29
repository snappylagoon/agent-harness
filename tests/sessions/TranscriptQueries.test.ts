import { afterAll, beforeAll, describe, expect, test } from "bun:test";

import { MikroUnit } from "@agent-harness/storage/orm/mikro/Unit";
import { measureSessionContext } from "@agent-harness/sessions/services/SessionContext";
import { getToolResults, getTranscript } from "@agent-harness/sessions/services/SessionReads";
import { seedLongSession } from "../support/LongSession";
import { ScriptedGenerator, answer } from "./SubAgentSupport";
import { ann, freshEnv } from "./ServicesCSupport";
import { AiWorkBoundaryExtension, stepMessage } from "@agent-harness/agent/records/Messages";
import { sessionMessageOf } from "@agent-harness/sessions/records/Message";
import { AiRole, aiMessageFromText } from "@agent-harness/core/Messages";


const TURNS = 25;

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

async function world() {
  const made = await freshEnv(new ScriptedGenerator(answer("x")));
  const ids = await seedLongSession(made.uow, made.session, made.timeline, { turns: TURNS, calls: 2, outputBytes: 50 });
  await made.uow.commit();
  return { ...made, ids };
}

const counted = async <T>(run: () => Promise<T>): Promise<{ readonly value: T; readonly ops: number }> => {
  operations = 0;
  const value = await run();
  return { value, ops: operations };
};

describe("sessions.transcript", () => {
  test("a window retains accepted-steer boundaries needed to order buffered output", async () => {
    const w = await world();
    const turnId = w.ids[0]!;
    const message = aiMessageFromText(AiRole.USER, "Change direction.", { id: "steer" });
    const progress = aiMessageFromText(AiRole.ASSISTANT, "Before.", { id: "model-work" });
    const marker = stepMessage([AiWorkBoundaryExtension.schema.parse({ message, progress })], { id: "boundary" });
    const messages = [marker, aiMessageFromText(AiRole.ASSISTANT, "Before.After.", { id: "model-work" }), message, aiMessageFromText(AiRole.ASSISTANT, "Done.", { id: "end" })];
    for (const [at, one] of messages.entries()) await w.uow.messages.append(sessionMessageOf(turnId, at + 4, one));
    await w.uow.commit();
    const page = await getTranscript(w.env, { caller: ann, sessionId: w.session.id, limit: 1, tail: 2 });
    expect(page.items[0]!.messages.map((entry) => entry.id)).toContain("boundary");
    expect(page.items[0]!.window!.messageIds).toEqual(["m-0-0", "steer", "end"]);
  });

  test.each([
    ["a page of 1 turn", 1],
    ["a page of 10 turns", 10],
    ["a page of 25 turns", 25],
  ])("%s costs the same few reads", async (_name, limit) => {
    const w = await world();
    const { value, ops } = await counted(() => getTranscript(w.env, { caller: ann, sessionId: w.session.id, limit }));
    expect(value.items).toHaveLength(limit);
    expect(ops).toBeLessThanOrEqual(7);
  });

  test.each([1, 7, 25, 100])("pages of %i turns are the whole thread, in order, with every message and call", async (limit) => {
    const w = await world();
    const seen: string[] = [];
    let afterDepth = 0;
    for (;;) {
      const page = await getTranscript(w.env, { caller: ann, sessionId: w.session.id, afterDepth, limit });
      for (const item of page.items) {
        seen.push(item.turn.id);
        expect(item.messages.map((message) => message.sequence)).toEqual([0, 1, 2, 3]);
        expect(item.toolCalls.map((call) => call.callId)).toEqual([`c-${item.turn.depth - 1}-0`, `c-${item.turn.depth - 1}-1`]);
      }
      if (page.nextAfterDepth === null) {
        break;
      }
      afterDepth = page.nextAfterDepth;
    }
    expect(seen).toEqual(w.ids);
  });

  test("a page past the end is empty and the last page says there is no more", async () => {
    const w = await world();
    expect((await getTranscript(w.env, { caller: ann, sessionId: w.session.id, afterDepth: TURNS })).nextAfterDepth).toBeNull();
    expect((await getTranscript(w.env, { caller: ann, sessionId: w.session.id, afterDepth: TURNS + 5 })).items).toEqual([]);
  });
});

describe("sessions.transcript newest first", () => {
  test("the first page is the newest turns, oldest first inside it, for the same few reads", async () => {
    const w = await world();
    const { value, ops } = await counted(() => getTranscript(w.env, { caller: ann, sessionId: w.session.id, newestFirst: true, limit: 10 }));
    expect(value.items.map((item) => item.turn.id)).toEqual(w.ids.slice(-10));
    expect(value.nextBeforeDepth).toBe(value.items[0]!.turn.depth);
    expect(value.nextAfterDepth).toBeNull();
    expect(ops).toBeLessThanOrEqual(7);
  });

  test.each([1, 7, 25, 100])("pages of %i turns walked back are the whole thread, in order", async (limit) => {
    const w = await world();
    const pages: string[][] = [];
    let beforeDepth: number | null = null;
    for (;;) {
      const page: Awaited<ReturnType<typeof getTranscript>> = await getTranscript(w.env, { caller: ann, sessionId: w.session.id, newestFirst: true, beforeDepth, limit });
      pages.unshift(page.items.map((item) => item.turn.id));
      if (page.nextBeforeDepth === null) break;
      beforeDepth = page.nextBeforeDepth;
    }
    expect(pages.flat()).toEqual(w.ids);
  });

  test("a page below the first turn is empty and says there is no more", async () => {
    const w = await world();
    const page = await getTranscript(w.env, { caller: ann, sessionId: w.session.id, newestFirst: true, beforeDepth: 1 });
    expect(page.items).toEqual([]);
    expect(page.nextBeforeDepth).toBeNull();
  });
});

describe("sessions.context.measure", () => {
  test("reads the last turns, not every turn, and reports the last request", async () => {
    const w = await world();
    const { value, ops } = await counted(() => measureSessionContext(w.env, { caller: ann, sessionId: w.session.id }));
    expect(value).toMatchObject({ source: "last_request", turnId: w.ids[TURNS - 1], totalTokens: 1000 + (TURNS - 1) * 50 });
    expect(ops).toBeLessThanOrEqual(5);
    expect(value.components).toHaveLength(40 + (TURNS - 1) * 4);
  });
});

describe("the turn repository's pages", () => {
  test.each([
    ["from the start", 0, 10, 10, true],
    ["from the middle", 20, 10, 5, false],
    ["exactly the rest", 15, 10, 10, false],
    ["past the end", 40, 10, 0, false],
  ])("onTimelinePage %s", async (_name, afterDepth, limit, count, more) => {
    const w = await world();
    const page = await w.uow.turns.onTimelinePage(w.timeline.id, { afterDepth, limit });
    expect(page.turns).toHaveLength(count);
    expect(page.more).toBe(more);
  });

  test("tailOfTimeline is the last turns, oldest first", async () => {
    const w = await world();
    expect((await w.uow.turns.tailOfTimeline(w.timeline.id, 3)).map((turn) => turn.id)).toEqual(w.ids.slice(-3));
    expect(await w.uow.turns.tailOfTimeline(w.timeline.id, 100)).toHaveLength(TURNS);
  });
});

describe("sessions getToolResults", () => {
  test("gives the whole result of the asked tool use ids of the turn, and ignores the others", async () => {
    const w = await world();
    const [first, second] = w.ids;
    const items = await getToolResults(w.env, { caller: ann, sessionId: w.session.id, turnId: first!, toolUseIds: ["use-0-1", "use-0-0", "use-1-0", "nope"] });
    expect(items).toEqual([
      { toolUseId: "use-0-0", output: "x".repeat(50), isError: false },
      { toolUseId: "use-0-1", output: "x".repeat(50), isError: false },
    ]);
    expect(await getToolResults(w.env, { caller: ann, sessionId: w.session.id, turnId: second!, toolUseIds: ["use-0-0"] })).toEqual([]);
  });

  test("a turn that is not of the session is not found", async () => {
    const w = await world();
    await expect(getToolResults(w.env, { caller: ann, sessionId: w.session.id, turnId: "no-such-turn", toolUseIds: ["use-1-0"] })).rejects.toMatchObject({ code: "turn_not_found" });
  });
});
