import { describe, expect, test } from "bun:test";

import { AiContextCompactedSchema, stepMessage } from "@agent-harness/agent/records/Messages";
import { AiAgentEventKind } from "@agent-harness/agent/events/Kinds";
import { aiMessageFromText, AiRole } from "@agent-harness/core/Messages";
import { OPERATIONS } from "@agent-harness/core/operations/Names";
import { SessionJournal, newJournalPolicy } from "@agent-harness/sessions/Journal";
import { MemoryChangeAction, MemoryLabelOrigin, newSessionMemoryLabel } from "@agent-harness/sessions/records/index";
import { START, fresh, seedSession, seedTurn, userMessage } from "../db/support";
import { made, runEvent } from "./RunSupport";

async function world(policy: Partial<ReturnType<typeof newJournalPolicy>> = {}) {
  const store = fresh();
  const { session, timeline } = await seedSession(store.uow, { ownerId: "ann", tenant: "acme" });
  const turn = await seedTurn(store.uow, session, timeline, 1, { lastEventAt: START });
  await store.uow.commit();
  const journal = new SessionJournal(store.uow, session, turn, newJournalPolicy({ timelineId: timeline.id, ...policy }), { maxBatchEvents: 1 });
  return { ...store, session, timeline, turn, journal };
}

type World = Awaited<ReturnType<typeof world>>;

const extracted = async (w: World, ...items: { kind?: string; text: string; tags?: string[] }[]) =>
  await w.journal.handle(runEvent(w, OPERATIONS["memory.extract"].id, made.facts(...items)).event);

describe("the facts a run projects", () => {
  test("a fact of an allowed kind not yet kept is written, tagged with the model's and the policy's tags, and one change names it", async () => {
    const w = await world({ memory: true, memoryTags: ["repo:a/b"] });
    await extracted(w, { text: "Ann uses bun", tags: ["tools"] });
    const kept = await w.uow.memories.active(w.session.id);
    expect(kept.map((memory) => memory.statement)).toEqual(["Ann uses bun"]);
    expect(kept[0]).toMatchObject({ sourceTurnId: w.turn.id, tenant: "acme", kind: "fact" });
    expect([...(kept[0]?.tags ?? [])].sort()).toEqual(["repo:a/b", "tools"]);
    const changes = await w.uow.memories.changesOf(w.session.id);
    expect(changes.map((change) => change.action)).toEqual([MemoryChangeAction.Extracted]);
    expect(changes[0]?.memoryIds).toEqual([String(kept[0]?.id)]);
  });

  test.each([
    ["a kind the policy does not keep", [{ kind: "preference", text: "likes tea" }], ["Ann uses bun"]],
    ["the same statement written differently (already kept)", [{ text: "  ANN uses BUN " }], ["Ann uses bun"]],
    ["the same statement twice in one run", [{ text: "Ann codes" }, { text: "ann codes" }], ["Ann uses bun", "Ann codes"]],
  ])("%s is not written", async (_name, items, expected) => {
    const w = await world({ memory: true, memoryKinds: ["fact"] });
    await extracted(w, { text: "Ann uses bun" });
    await extracted(w, ...items);
    expect((await w.uow.memories.active(w.session.id)).map((memory) => memory.statement)).toEqual(expected);
  });

  test("nothing is kept while the policy keeps no memory", async () => {
    const w = await world({ memory: false });
    await extracted(w, { text: "Ann uses bun" });
    expect(await w.uow.memories.active(w.session.id)).toEqual([]);
  });

  test("past maxItems the oldest are superseded, and the newest stands where they were", async () => {
    const w = await world({ memory: true, maxItems: 2 });
    for (const text of ["one", "two", "three"]) {
      await extracted(w, { text });
    }
    expect((await w.uow.memories.active(w.session.id)).map((memory) => memory.statement)).toEqual(["two", "three"]);
    const all = await w.uow.memories.ofSession(w.session.id);
    expect(all.find((memory) => memory.statement === "one")?.supersededBy).toBe(all.find((memory) => memory.statement === "three")?.id ?? null);
  });

  test("the run keeps the ids it made as its refs", async () => {
    const w = await world({ memory: true });
    const one = runEvent(w, OPERATIONS["memory.extract"].id, made.facts({ text: "Ann uses bun" }));
    await w.journal.handle(one.event);
    const [kept] = await w.uow.memories.active(w.session.id);
    expect((await w.uow.operationRuns.get(one.run.id))?.refs).toEqual({ memoryIds: [String(kept?.id)] });
  });
});

describe("the labels the model may put on a fact (operations.memory.options.labels.mode)", () => {
  async function labelled(mode: "off" | "existing" | "create") {
    const w = await world({ memory: true, memoryLabelsMode: mode, memoryTags: ["repo:a/b"] });
    await w.uow.memoryLabels.add(newSessionMemoryLabel({ tenant: "acme", name: "mine" }));
    await extracted(w, { text: "Ann uses bun", tags: ["mine", "invented"] }, { kind: "gotcha", text: "bun is fast" });
    const kept = await w.uow.memories.active(w.session.id);
    const registry = (await w.uow.memoryLabels.list("acme")).filter((label) => label.origin === MemoryLabelOrigin.Model);
    return { tags: [...(kept[0]?.tags ?? [])].sort(), kept: kept.map((memory) => memory.kind), registered: registry.map((label) => `${label.name}:${label.purpose}`).sort() };
  }

  test.each([
    ["off", { tags: ["repo:a/b"], kept: ["fact"], registered: [] }],
    ["existing", { tags: ["mine", "repo:a/b"], kept: ["fact"], registered: [] }],
    ["create", { tags: ["invented", "mine", "repo:a/b"], kept: ["fact", "gotcha"], registered: ["gotcha:category", "invented:tag"] }],
  ] as const)("%s", async (mode, expected) => {
    expect(await labelled(mode)).toEqual(expected as never);
  });
});

describe("the block a compaction stores", () => {
  const block = (content: string) => ({ content, coveredTurnIds: [] as string[], throughMessageId: null, producedBy: "test:m", tokenCount: 3, replacedTokenCount: 7, skills: [] });
  const recordOf = (id: string, activeSummaryId: string) =>
    stepMessage(
      [AiContextCompactedSchema.parse({ node: "compaction", covers: ["m1"], tokensBefore: 80_000, tokensAfter: 12_500, activeSummaryId, summaryMessageId: "sum", outcome: "compacted" })],
      { id },
    );

  test.each([
    ["before any assistant work", false, "before"],
    ["after assistant work has started", true, "during"],
  ])("is a revision of the timeline, and its record adds a separator %s", async (_name, worked, placement) => {
    const w = await world({ summary: true });
    await w.journal.record(userMessage("m1", "first"));
    if (worked) {
      await w.journal.record(aiMessageFromText(AiRole.ASSISTANT, "working...", { id: "a1" }));
    }
    for (const [step, gist] of [["c1", "the gist"], ["c2", "the gist again"]] as const) {
      const id = await w.journal.recordCompactBlock({ ...block(gist), coveredTurnIds: [w.turn.id] });
      await w.journal.recordCompaction(recordOf(step, id!));
    }
    const latest = await w.uow.summaries.latest(w.session.id, w.timeline.id);
    expect(latest).toMatchObject({ revision: 2, throughTurnId: w.turn.id, content: "the gist again", tokenCount: 3, replacedTokenCount: 7 });
    const storedTurn = await w.uow.turns.get(w.turn.id);
    expect(storedTurn?.snapshot["separators"]).toEqual([
      expect.objectContaining({ kind: "compacted", revision: 1, turnsCovered: 1, trigger: "tokens", placement }),
      expect.objectContaining({ kind: "compacted", summaryId: latest?.id, revision: 2, tokensBefore: 80_000, tokensAfter: 12_500, placement }),
    ]);
  });
});

describe("the beat in the transaction of an event", () => {
  test.each([
    ["half a second after the last", 0.5, 0],
    ["a second after the last", 1, 1],
  ])("an event %s moves the turn's clock only when due", async (_name, seconds, moved) => {
    const { journal, uow, turn } = await world();
    const at = new Date(START.getTime() + seconds * 1000);
    await journal.handle({
      kind: AiAgentEventKind.TurnStarted,
      id: "e1",
      agentId: "a",
      turnId: turn.id,
      seq: 1,
      at,
    } as never);
    expect((await uow.turns.get(turn.id))?.lastEventAt?.getTime()).toBe(START.getTime() + moved * 1000);
  });
});
