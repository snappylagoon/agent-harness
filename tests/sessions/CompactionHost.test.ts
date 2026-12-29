import { describe, expect, test } from "bun:test";

import { aiAgentContextSentMessages } from "@agent-harness/agent/records/Context";
import { AiContextCompactedSchema, AiContextCompactedExtension, stepMessage } from "@agent-harness/agent/records/Messages";
import { aiMessageExtensions } from "@agent-harness/core";
import { AiRole, aiMessageFromText } from "@agent-harness/core/Messages";
import { availableCheckpoints } from "@agent-harness/sessions/CheckpointHydrate";
import { newJournalPolicy } from "@agent-harness/sessions/Journal";
import { projectCompaction } from "@agent-harness/sessions/JournalProjection";
import type { ProjectionScope } from "@agent-harness/sessions/JournalProjection";
import { SessionTurnState, newSessionTimeline, SummaryTrigger, newSessionSummary } from "@agent-harness/sessions/records/index";
import { SeparatorKind, separatorsOfTurn } from "@agent-harness/sessions/Separators";
import { sessionMessageOf } from "@agent-harness/sessions/records/Message";
import { agentContext } from "../agent/EngineSupport";
import { fresh, seedSession, seedTurn } from "../db/support";

const say = (id: string, text: string) => aiMessageFromText(AiRole.USER, text, { id });
const reply = (id: string, text: string) => aiMessageFromText(AiRole.ASSISTANT, text, { id });

async function world() {
  const made = fresh();
  const { session, timeline } = await seedSession(made.uow, { ownerId: "ann", tenant: "acme" });
  const t1 = await seedTurn(made.uow, session, timeline, 1, { tenant: "acme", state: SessionTurnState.FinalAnswer });
  const t2 = await seedTurn(made.uow, session, timeline, 2, { tenant: "acme", state: SessionTurnState.FinalAnswer });
  const t3 = await seedTurn(made.uow, session, timeline, 3, { tenant: "acme", state: SessionTurnState.Running });
  const groups = [
    [t1, [say("u1", "one"), reply("a1", "ok")]],
    [t2, [say("u2", "two"), reply("a2", "ok")]],
    [t3, [say("u3", "three")]],
  ] as const;
  for (const [turn, messages] of groups) {
    for (const [sequence, message] of messages.entries()) {
      await made.uow.messages.append(sessionMessageOf(turn.id, sequence, message));
    }
  }
  const stored = (revision: number, turns: readonly string[], timelineId = timeline.id) =>
    newSessionSummary({
      sessionId: session.id,
      timelineId,
      throughTurnId: turns[turns.length - 1]!,
      revision,
      trigger: SummaryTrigger.Cadence,
      content: `summary ${revision}`,
      producedBy: "test",
      turnsCovered: turns.length,
      coveredTurnIds: turns,
    });
  await made.uow.commit();
  return { ...made, session, timeline, turns: [t1, t2, t3], groups: groups.map(([turn, messages]) => [turn, messages] as const), stored };
}

describe("availableSummaries hydration", () => {
  test.each([
    ["a checkpoint on the history is listed with the ids of its messages", [["s", [0, 1]]], ["summary 1"]],
    ["newest revision first", [["a", [0]], ["b", [0, 1]]], ["summary 2", "summary 1"]],
    ["a checkpoint with a turn outside the history is left out", [["s", [0, 5]]], []],
    ["a checkpoint with no covered turn (stored before checkpoints) is left out", [["s", []]], []],
  ] as const)("%s", async (_name, rows, expected) => {
    const w = await world();
    const summaries = rows.map(([, at], index) => w.stored(index + 1, at.map((i) => (i === 5 ? "elsewhere" : w.turns[i]!.id))));
    const listed = availableCheckpoints(summaries, w.groups);
    expect(listed.map((one) => one.content)).toEqual([...expected]);
  });

  test("the message ids of the covered turns are the checkpoint's covered messages", async () => {
    const w = await world();
    const [one] = availableCheckpoints([w.stored(1, [w.turns[0]!.id, w.turns[1]!.id])], w.groups);
    expect(one?.coveredMessageIds).toEqual(["u1", "a1", "u2", "a2"]);
  });

  test("the repository lists only the checkpoints of the timeline", async () => {
    const w = await world();
    const other = newSessionTimeline({ sessionId: w.session.id });
    await w.uow.timelines.add(other);
    await w.uow.summaries.add(w.stored(1, [w.turns[0]!.id]));
    await w.uow.summaries.add(w.stored(2, [w.turns[0]!.id], other.id));
    const found = await w.uow.summaries.coveringTurns(w.session.id, w.timeline.id, w.turns.map((turn) => turn.id));
    expect(found.map((one) => one.revision)).toEqual([1]);
  });

  test("listing checkpoints changes no message the model sees", async () => {
    const w = await world();
    const messages = w.groups.flatMap(([, group]) => [...group]);
    const plain = agentContext(messages, { turnLength: 1 });
    const listed = { ...plain, availableSummaries: availableCheckpoints([w.stored(1, [w.turns[0]!.id])], w.groups) };
    expect(listed.availableSummaries).toHaveLength(1);
    expect(aiAgentContextSentMessages(listed)).toEqual(aiAgentContextSentMessages(plain));
  });
});

describe("the journal projects an AiContextCompacted record", () => {
  const scopeOf = (w: Awaited<ReturnType<typeof world>>, summary: boolean): ProjectionScope => ({
    uow: w.uow,
    policy: newJournalPolicy({ timelineId: w.timeline.id, summary }),
    sessionId: w.session.id,
    turnId: w.turns[2]!.id,
    tenant: "acme",
    agentRef: "agent",
    sessionType: "chat",
    ownerId: "ann",
    teamRef: null,
    embeddingModel: null,
    screen: null,
    offering: null,
    summaryTrigger: SummaryTrigger.Tokens,
  });
  const recordOf = (fields: object) =>
    stepMessage([AiContextCompactedSchema.parse({ node: "compaction", tokensBefore: 900, tokensAfter: 300, ...fields })], { id: "c1" });

  test("an applied checkpoint adds a compacted separator that points at it, and no summary row", async () => {
    const w = await world();
    const checkpoint = w.stored(1, [w.turns[0]!.id, w.turns[1]!.id]);
    await w.uow.summaries.add(checkpoint);
    await projectCompaction(scopeOf(w, true), recordOf({ activeSummaryId: checkpoint.id, covers: ["u1", "a1", "u2", "a2"] }));
    const turn = (await w.uow.turns.get(w.turns[2]!.id))!;
    expect(separatorsOfTurn(turn)).toEqual([
      expect.objectContaining({ kind: SeparatorKind.Compacted, summaryId: checkpoint.id, revision: 1, turnsCovered: 2, tokensBefore: 900, tokensAfter: 300, placement: "before" }),
    ]);
    expect(await w.uow.summaries.revisions(w.session.id, w.timeline.id)).toHaveLength(1);
  });

  test.each([
    ["a shrink with no checkpoint still shows the change in size", { shrunkToolUseIds: ["use-1"] }, 1],
    ["a record while summaries are not projected adds nothing", { shrunkToolUseIds: ["use-1"] }, 0],
  ] as const)("%s", async (_name, fields, count) => {
    const w = await world();
    await projectCompaction(scopeOf(w, count === 1), recordOf(fields));
    const turn = (await w.uow.turns.get(w.turns[2]!.id))!;
    const found = separatorsOfTurn(turn);
    expect(found).toHaveLength(count);
    if (count === 1) {
      expect(found[0]).toMatchObject({ summaryId: null, tokensBefore: 900, tokensAfter: 300 });
    }
  });

  test.each(["short", "failed"] as const)("a %s pass that changed nothing adds no separator", async (outcome) => {
    const w = await world();
    await projectCompaction(scopeOf(w, true), recordOf({ outcome, tokensAfter: 900 }));
    expect(separatorsOfTurn((await w.uow.turns.get(w.turns[2]!.id))!)).toHaveLength(0);
  });

  test("a message with no compaction record adds nothing", async () => {
    const w = await world();
    await projectCompaction(scopeOf(w, true), reply("a9", "plain"));
    expect(separatorsOfTurn((await w.uow.turns.get(w.turns[2]!.id))!)).toHaveLength(0);
    expect(aiMessageExtensions(recordOf({}), AiContextCompactedExtension)).toHaveLength(1);
  });
});
