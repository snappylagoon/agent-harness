import { afterAll, beforeAll, describe, expect, test } from "bun:test";

import { AiToolCallState } from "@agent-harness/agent/tools/Call";
import "@agent-harness/agent/records/Messages";
import { AiMessageSchema, AiRole } from "@agent-harness/core/Messages";
import { appendTurnSeparator } from "@agent-harness/sessions/Separators";
import { SessionTurnState, sessionMessageOf, sessionToolCallOf } from "@agent-harness/sessions/records/index";
import { getTranscript, listTurnMessages } from "@agent-harness/sessions/services/SessionReads";
import { MikroUnit } from "@agent-harness/storage/orm/mikro/Unit";

import { transcriptTurnView } from "../../apps/agent-harness-api/src/Adapters";
import { seedTurn, toolCall } from "../db/support";
import { ScriptedGenerator, answer } from "./SubAgentSupport";
import { ann, freshEnv } from "./ServicesCSupport";

const SIZES = Object.fromEntries([["tokensBefore", 900], ["tokensAfter", 400]]) as Record<"tokensBefore" | "tokensAfter", number>;
const USAGE = Object.fromEntries([["inputTokens", 1], ["outputTokens", 1]]);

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

/**
 * One turn: the request (0), then `rounds` of [step, tool_use, tool_result], then the answer. A stage 1 compaction
 * happened before the round `compactedAt`: its only place is the step record of that round.
 */
async function world(rounds: number, compactedAt = 1, summarizedAt = -1) {
  const made = await freshEnv(new ScriptedGenerator(answer("x")));
  const turn = await seedTurn(made.uow, made.session, made.timeline, 1, { state: SessionTurnState.FinalAnswer });
  appendTurnSeparator(turn, { kind: "compacted", summaryId: null, summaryMessageId: null, revision: null, turnsCovered: 0, ...SIZES, trigger: "tokens", placement: "during" });
  if (summarizedAt >= 0) appendTurnSeparator(turn, { kind: "compacted", summaryId: null, summaryMessageId: "sum", revision: null, turnsCovered: 1, ...{ ...SIZES, tokensBefore: 0 + 1 }, trigger: "tokens", placement: "during" } as never);
  await made.uow.turns.save(turn);
  let sequence = 0;
  const add = async (id: string, role: AiRole, content: unknown[]) =>
    await made.uow.messages.append(sessionMessageOf(turn.id, sequence++, AiMessageSchema.parse({ id, role, content })));
  await add("ask", AiRole.USER, [{ kind: "text", text: "do it" }]);
  for (let round = 0; round < rounds; round += 1) {
    if (round === compactedAt) await add("step-compacted", AiRole.of("step"), [{ kind: "extension", type: "context_compacted", node: "n", ...SIZES }]);
    if (round === summarizedAt) {
      await add("sum", AiRole.USER, [{ kind: "text", text: "summary" }]);
      await add("step-summarized", AiRole.of("step"), [
        { kind: "extension", type: "summarized", node: "n", summaryMessageId: "sum", covers: ["ask"], address: "a:b", usage: USAGE },
        { kind: "extension", type: "summary_failed", node: "n", code: "c" },
      ]);
    }
    await add(`use-${round}`, AiRole.ASSISTANT, [{ kind: "tool_use", toolUseId: `t${round}`, name: "bash", input: {} }]);
    await add(`res-${round}`, AiRole.TOOL, [{ kind: "tool_result", toolUseId: `t${round}`, output: "ok" }]);
    await made.uow.toolCalls.add(sessionToolCallOf(turn.id, toolCall(`c${String(round).padStart(3, "0")}`, {
      toolUseId: `t${round}`, state: AiToolCallState.Succeeded, result: { kind: "tool_result", toolUseId: `t${round}`, output: "ok", isError: false }, resultMessageId: `res-${round}`,
    })));
  }
  await add("done", AiRole.ASSISTANT, [{ kind: "text", text: "done" }]);
  await made.uow.commit();
  return { ...made, turn };
}

type Wire = { readonly messages: readonly { readonly id: string; readonly sequence: number }[]; readonly toolCalls: readonly { readonly toolUseId: string; readonly call: { readonly result: unknown } }[]; readonly separators: readonly Record<string, unknown>[]; readonly olderBeforeSequence?: number | null };
const view = (turn: Parameters<typeof transcriptTurnView>[0], lean = false): Wire => transcriptTurnView(turn, { lean }) as unknown as Wire;
const idsOf = (wire: Wire) => wire.messages.map((message) => message.id);

describe("part of a turn", () => {
  test.each([
    { tail: 3, messages: ["use-9", "res-9"], calls: ["t9"] },
    { tail: 5, messages: ["use-8", "res-8", "use-9", "res-9"], calls: ["t8", "t9"] },
  ])("tail $tail keeps the trigger and only the newest messages and their calls", async ({ tail, messages, calls }) => {
    const w = await world(10);
    const page = await getTranscript(w.env, { caller: ann, sessionId: w.session.id, tail });
    const item = view(page.items[0]!);
    expect(idsOf(item)).toEqual(["ask", ...messages, "done"]);
    expect(item.toolCalls.map((call) => call.toolUseId)).toEqual([...calls]);
    expect(item.olderBeforeSequence).toBe(item.messages[1]!.sequence);
    // The line's place is older than the page and is still named.
    expect(item.separators).toMatchObject([{ kind: "compacted", summaryMessageId: "use-1", beforeSequence: 4 }]);
  });

  test("a summarising and a failed compaction keep their places, and the summary message stays hidden", async () => {
    const w = await world(10, 1, 3);
    const places = (wire: Wire) => wire.separators.map(({ beforeSequence: _at, ...line }) => line);
    const whole = view((await getTranscript(w.env, { caller: ann, sessionId: w.session.id })).items[0]!);
    const tail = view((await getTranscript(w.env, { caller: ann, sessionId: w.session.id, tail: 2 })).items[0]!);
    expect(places(tail)).toEqual(places(whole));
    expect(whole.separators).toMatchObject([{ summaryMessageId: "use-1" }, { summaryMessageId: "use-3" }, { kind: "compaction_failed", beforeMessageId: "use-3" }]);
    expect(idsOf(whole)).not.toContain("sum");
  });

  test("a tail longer than the turn is the whole turn and leaves nothing older", async () => {
    const w = await world(2);
    const whole = view((await getTranscript(w.env, { caller: ann, sessionId: w.session.id })).items[0]!);
    const tail = view((await getTranscript(w.env, { caller: ann, sessionId: w.session.id, tail: 200 })).items[0]!);
    expect(idsOf(tail)).toEqual(idsOf(whole));
    expect(tail.olderBeforeSequence).toBeNull();
    expect(whole.olderBeforeSequence).toBeUndefined();
  });

  test.each([1, 2, 7, 200])("pages of %i walked back are the whole turn, in reading order, each with the calls it names", async (limit) => {
    const w = await world(10);
    const whole = view((await getTranscript(w.env, { caller: ann, sessionId: w.session.id })).items[0]!);
    const seen: string[] = [];
    let beforeSequence: number | null = null;
    do {
      const page: Wire = view(await listTurnMessages(w.env, { caller: ann, sessionId: w.session.id, turnId: w.turn.id, beforeSequence, limit }), true);
      const named = page.messages.map((message) => message.id).filter((id) => /^(use|res)-/.test(id)).map((id) => `t${id.split("-")[1]}`);
      expect(page.toolCalls.map((call) => call.toolUseId).sort()).toEqual([...new Set(named)].sort());
      // The result message repeats each result, on this page or a newer one.
      expect(page.toolCalls.every((call) => call.call.result === null)).toBe(true);
      expect(page.separators).toMatchObject([{ summaryMessageId: "use-1" }]);
      seen.unshift(...idsOf(page));
      beforeSequence = page.olderBeforeSequence ?? null;
    } while (beforeSequence !== null);
    expect(seen).toEqual(idsOf(whole));
  });

  test.each([
    ["sessions.transcript tail", (w: Awaited<ReturnType<typeof world>>) => getTranscript(w.env, { caller: ann, sessionId: w.session.id, tail: 5 })],
    ["turns.messages.list", (w: Awaited<ReturnType<typeof world>>) => listTurnMessages(w.env, { caller: ann, sessionId: w.session.id, turnId: w.turn.id, limit: 5 })],
  ])("%s costs the same few reads for a long turn", async (_name, read) => {
    const costs: number[] = [];
    for (const rounds of [20, 400]) {
      const w = await world(rounds);
      operations = 0;
      await read(w);
      costs.push(operations);
    }
    expect(costs[1]).toBe(costs[0]!);
    expect(costs[1]).toBeLessThanOrEqual(13);
  });

  test("a turn that is not of the session is not found", async () => {
    const w = await world(1);
    await expect(listTurnMessages(w.env, { caller: ann, sessionId: w.session.id, turnId: "no-such-turn" })).rejects.toMatchObject({ code: "turn_not_found" });
  });
});
