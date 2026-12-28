import { describe, expect, test } from "bun:test";

import { AiCallerSchema } from "@agent-harness/core/Caller";
import { AiRole } from "@agent-harness/core/Messages";
import { SummaryTrigger, newSessionSummary } from "@agent-harness/sessions/records/index";
import { branchFromMessage } from "@agent-harness/sessions/services/SessionBranching";
import { generate } from "@agent-harness/sessions/services/SessionGeneration";
import { createSessionEnv } from "@agent-harness/sessions/services/Support";
import { ScriptedGenerator, answer } from "../agent/EngineSupport";
import { fresh, seedSession } from "../db/support";
import { sourceOf } from "./ServicesCSupport";

const ann = AiCallerSchema.parse({ id: "ann" });

async function world() {
  const made = fresh();
  const seeded = await seedSession(made.uow, { ownerId: "ann", tenant: "acme" });
  await made.uow.commit();
  const model = new ScriptedGenerator(answer("one"), answer("two"), answer("three"));
  const env = createSessionEnv({ uow: made.uow, clock: made.clock, agents: sourceOf(model, { clock: made.clock }), heartbeatSeconds: 0 });
  for (const text of ["a", "b", "c"]) {
    await generate(env, { caller: ann, sessionId: seeded.session.id, message: text });
  }
  const turns = await made.uow.turns.onTimeline(seeded.timeline.id);
  return { ...made, ...seeded, env, turns };
}

type W = Awaited<ReturnType<typeof world>>;

const checkpoint = (w: W, revision: number, through: number, covered: number[]) =>
  newSessionSummary({
    sessionId: w.session.id,
    timelineId: w.timeline.id,
    throughTurnId: w.turns[through]!.id,
    revision,
    trigger: SummaryTrigger.Cadence,
    content: `rev ${revision}`,
    producedBy: "test",
    coveredTurnIds: covered.map((at) => w.turns[at]!.id),
    kept: { messages: 2 },
    skills: ["s"],
  });

const branchAt = async (w: W, at: number) => {
  const held = await w.uow.messages.ofTurns([w.turns[at]!.id]);
  const reply = held.map((row) => row.message).find((message) => message.role === AiRole.ASSISTANT)!;
  return await branchFromMessage(w.env, { caller: ann, sessionId: w.session.id, messageId: reply.id! });
};

describe("branching from a message copies the checkpoints it fully covers", () => {
  test.each([
    ["covered inside the copy: copied, renumbered", [[1, 0, [0]]], 1, [{ rev: 1, through: 0, covered: [0] }]],
    ["through turn after the cut: not copied", [[1, 2, [0, 1, 2]]], 1, []],
    ["only the fully covered rows, renumbered from 1", [[3, 0, [0]], [5, 1, [0, 1]], [6, 2, [0, 1, 2]]], 1, [{ rev: 1, through: 0, covered: [0] }, { rev: 2, through: 1, covered: [0, 1] }]],
  ] as const)("%s", async (_name, rows, cut, expected) => {
    const w = await world();
    for (const [revision, through, covered] of rows) {
      await w.uow.summaries.add(checkpoint(w, revision, through, [...covered]));
    }
    const branched = await branchAt(w, cut);
    const copiedTurns = await w.uow.turns.onTimeline(branched.timeline.id);
    const found = [...(await w.uow.summaries.revisions(branched.session.id, branched.timeline.id))].reverse();
    expect(found.map((one) => ({ rev: one.revision, through: copiedTurns.findIndex((t) => t.id === one.throughTurnId), covered: one.coveredTurnIds.map((id) => copiedTurns.findIndex((t) => t.id === id)) }))).toEqual(
      expected.map((one) => ({ ...one, covered: [...one.covered] })),
    );
    for (const one of found) {
      expect(one).toMatchObject({ sessionId: branched.session.id, kept: { messages: 2 }, skills: ["s"] });
    }
  });
});

describe("branching from a message copies the turn summary rows", () => {
  test("to the new turn ids, with the same memories", async () => {
    const w = await world();
    await w.uow.summaries.putTurnSummary({
      turnId: w.turns[0]!.id,
      timelineId: w.timeline.id,
      sessionId: w.session.id,
      tenant: w.session.tenant,
      summary: { content: "gist", producedBy: "test" },
      extraction: { through: { kind: "turn" }, memoryIds: ["m1"] },
    });
    const branched = await branchAt(w, 1);
    const [first, second] = await w.uow.turns.onTimeline(branched.timeline.id);
    expect(await w.uow.summaries.turnSummariesFor([first!.id, second!.id])).toMatchObject([
      { turnId: first!.id, sessionId: branched.session.id, content: "gist", extracted: { kind: "turn" }, memoryIds: ["m1"] },
    ]);
  });
});
