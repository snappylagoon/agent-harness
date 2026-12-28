import { describe, expect, test } from "bun:test";

import { EmbeddingPurpose, UsageCategory, sumUsd } from "@agent-harness/core";
import { newSessionTurn, SessionTurnState } from "@agent-harness/sessions/records/index";
import type { SessionMessageUsage, SessionTurn, SessionUsageItem } from "@agent-harness/sessions/records/index";
import type { ISessionUnitOfWork } from "@agent-harness/sessions/repositories/index";
import { turnCostBreakdown } from "@agent-harness/sessions/TurnCostBreakdown";
import { TurnSpend } from "@agent-harness/sessions/TurnSpend";
import { recordSharedUsage, recordUsage, settleTurn, turnCostOf, type OfferingPricing, type TurnCost } from "@agent-harness/sessions/Usage";
import type { SessionEnv } from "@agent-harness/sessions/services/Support";

const at = new Date("2026-12-01T12:00:00Z");
const OFFERING = { pricing: { prompt: "0.000001", completion: "0.000002", overrides: [] }, discount: undefined } as unknown as OfferingPricing;
const FREE = { pricing: { prompt: "0", completion: "0", overrides: [] }, discount: undefined } as unknown as OfferingPricing;

/** The ledger and one turn's stored state, with what a late row writes to the turn. */
class Ledger {
  readonly rows: SessionMessageUsage[] = [];
  readonly settled: TurnCost[] = [];
  state: SessionTurnState = SessionTurnState.FinalAnswer;
  readonly uow = {
    usage: {
      record: async (row: SessionMessageUsage, _items: readonly SessionUsageItem[]): Promise<boolean> => {
        if (this.rows.some((held) => held.turnId === row.turnId && held.messageId === row.messageId)) return false;
        this.rows.push(row);
        return true;
      },
      remove: async (turnId: string, messageId: string): Promise<void> => {
        const found = this.rows.findIndex((row) => row.turnId === turnId && row.messageId === messageId);
        if (found >= 0) this.rows.splice(found, 1);
      },
      callsOfTurns: async (ids: readonly string[]) => this.rows.filter((row) => ids.includes(row.turnId)),
    },
    turns: {
      lockForUsage: async () => this.state,
      settleUsage: async (_turnId: string, cost: TurnCost): Promise<void> => void this.settled.push(cost),
    },
    commit: async (): Promise<void> => undefined,
    rollback: async (): Promise<void> => undefined,
  } as unknown as ISessionUnitOfWork;

  async add(messageId: string, purpose: string, inputTokens: number, offering: OfferingPricing | null = OFFERING) {
    return await recordUsage(this.uow, {
      tenant: "t", sessionId: "s", turnId: "turn", messageId, purpose, step: 1, node: null, address: "p:m", stopReason: null,
      usage: { inputTokens, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, units: [] }, at, offering,
    });
  }
}

describe("a turn's total", () => {
  test.each([
    ["every call priced", [["turn", OFFERING], ["memory.extract", OFFERING]], "0.000002", 0],
    ["an unpriced background call does not blank it", [["turn", OFFERING], ["memory.extract", null]], "0.000001", 1],
    ["an unpriced call of the turn's own makes it unknown", [["turn", null], ["memory.extract", OFFERING]], null, 1],
    ["a free embedder shows zero", [[EmbeddingPurpose.Message, FREE]], "0", 0],
  ] as const)("%s", async (_name, calls, costUsd, unpricedMessages) => {
    const ledger = new Ledger();
    for (const [index, [purpose, offering]] of calls.entries()) await ledger.add(`m${index}`, purpose, 1, offering);
    expect(turnCostOf(ledger.rows)).toEqual({ costUsd, unpricedMessages });
  });
});

describe("a call recorded after the turn", () => {
  test("moves the ended turn's total, once", async () => {
    const ledger = new Ledger();
    await ledger.add("m1", "turn", 1);
    await ledger.add("m2", "memory.extract", 2);
    await ledger.add("m2", "memory.extract", 2);
    expect(ledger.settled).toEqual([{ costUsd: "0.000003", unpricedMessages: 0 }]);
  });

  test("leaves a turn that has not ended to its close", async () => {
    const ledger = new Ledger();
    ledger.state = SessionTurnState.Running;
    await ledger.add("m1", "memory.extract", 2);
    expect(ledger.settled).toEqual([]);
  });

  test("the rest of what the loop spent is not reduced by background rows", async () => {
    const ledger = new Ledger();
    ledger.state = SessionTurnState.Running;
    await ledger.add("m1", "turn", 100);
    await ledger.add("m2", "memory.recall", 40);
    const turn = newSessionTurn({ sessionId: "s", originTimelineId: "t", depth: 0 }) as SessionTurn;
    turn.id = "turn";
    await settleTurn(ledger.uow, turn, { spent: { inputTokens: 130, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, units: [] }, at });
    expect(ledger.rows.find((row) => row.messageId === "turn-rest")?.inputTokens).toBe(30);
  });
});

test("a call that several turns pay adds up exactly to what was billed", async () => {
  const ledger = new Ledger();
  await recordSharedUsage(
    ledger.uow,
    { tenant: "t", step: 0, node: null, address: "p:m", stopReason: null, at, offering: OFFERING, usage: { inputTokens: 100, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, units: [] } },
    [1, 1, 1].map((weight, index) => ({ sessionId: "s", turnId: `turn${index}`, messageId: `m${index}`, purpose: EmbeddingPurpose.Message, weight })),
  );
  expect(ledger.rows.reduce((total, row) => total + row.inputTokens, 0)).toBe(100);
  expect(sumUsd(ledger.rows.map((row) => row.costUsd!))).toBe("0.0001");
});

test("the breakdown names each category that made a call, embeddings by what was embedded", async () => {
  const ledger = new Ledger();
  await ledger.add("m1", "turn", 10);
  await ledger.add("m2", EmbeddingPurpose.Message, 1);
  await ledger.add("m3", EmbeddingPurpose.Query, 2, null);
  const made = turnCostBreakdown(ledger.rows);
  expect([made.totalCostUsd, made.unpricedCalls]).toEqual(["0.000011", 1]);
  expect(made.breakdown.map((line) => [line.category, line.calls, line.parts.map((part) => part.part)])).toEqual([
    [UsageCategory.Model, 1, []],
    [UsageCategory.Embeddings, 2, ["messages", "queries"]],
  ]);
});

test("a search query made while the turn's loop runs is written as that turn's", async () => {
  const ledger = new Ledger();
  ledger.state = SessionTurnState.Running;
  const spend = new TurnSpend({ tenant: "t", sessionId: "s", turnId: "turn" });
  async function* loop() {
    await Promise.resolve();
    TurnSpend.current()?.query("p:embed", { inputTokens: 3, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, units: [] }, at);
    yield 1;
  }
  for await (const _item of spend.iterate(loop())) expect(TurnSpend.current()).toBeNull();
  await spend.write({ uow: ledger.uow, client: null } as unknown as SessionEnv);
  expect(ledger.rows.map((row) => [row.purpose, row.turnId, row.inputTokens])).toEqual([[EmbeddingPurpose.Query, "turn", 3]]);
});
