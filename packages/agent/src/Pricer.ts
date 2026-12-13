import type { AiUsage } from "@agent-harness/core/generation/index";

/**
 * `IAiPricer`: what one model call cost, asked by the loop as each answer is recorded (`AiGenerated.costUsd`).
 *
 * The loop knows tokens, not prices: a host that keeps a price list hands it in (`AiAgent({ pricer })`), and the turn's
 * spend then has a cost that `budget.maxCostUsd` is checked against. A session prices with its tenant's list. `null`,
 * for a model the list does not price: the call counts no cost, and is never priced at $0.
 *
 * Money is a decimal string (`"0.0001234"`), the TS form of Python's `Decimal`; `records/Money.ts` adds them exactly.
 */
export interface IAiPricer {
  /**
   * The cost of a call to `address` (`provider:model`) that used `usage`, at the price in force `at`; `null` when any of
   * what it used has no price.
   */
  cost(address: string, usage: AiUsage, at: Date): Promise<string | null>;
}
