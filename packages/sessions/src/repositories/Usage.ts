import type { SessionMessageContext, SessionMessageUsage, SessionUsageItem } from "../records";
import type { UsageFilter, UsageRow } from "./Turns";

/** What a report of operations' spend is grouped by: the aspect (`title`) or the operation (`title.generate`), the ledger's purpose. */
export const OperationUsageGroup = { Aspect: "aspect", Operation: "operation" } as const;
export type OperationUsageGroup = (typeof OperationUsageGroup)[keyof typeof OperationUsageGroup];

/**
 * A sum of messages' usage. `costUsd` (a decimal string) is the sum of the priced ones; `unpricedMessages` says how many
 * were left out, so a total is never mistaken for the whole when it is not.
 */
export type UsageTotals = {
  readonly messages: number;
  readonly inputTokens: number;
  readonly outputTokens: number;
  readonly cacheReadTokens: number;
  readonly cacheWriteTokens: number;
  readonly costUsd: string;
  readonly unpricedMessages: number;
};

export function usageTotals(init: Partial<UsageTotals> = {}): UsageTotals {
  return {
    messages: 0,
    inputTokens: 0,
    outputTokens: 0,
    cacheReadTokens: 0,
    cacheWriteTokens: 0,
    costUsd: "0",
    unpricedMessages: 0,
    ...init,
  };
}

/** Every message of the total was priced. */
export function usageTotalsComplete(totals: UsageTotals): boolean {
  return totals.unpricedMessages === 0;
}

/** `ISessionUsageRepository`: what each generated message used and cost. */
export interface ISessionUsageRepository {
  /** Add a message's usage and its items; false, and nothing added, when the message has its usage already. */
  record(usage: SessionMessageUsage, items: readonly SessionUsageItem[]): Promise<boolean>;

  /** A message's usage and its items, gone (the turn's rest, recomputed when the turn ends again). */
  remove(turnId: string, messageId: string): Promise<void>;

  totalsOfTurns(turnIds: readonly string[]): Promise<UsageTotals>;

  /** What a message's request was made of; nothing is added when it has its composition already. */
  recordContext(context: SessionMessageContext): Promise<void>;

  /** The compositions of the messages of these turns (any purpose), in no order. */
  contextsOfTurns(turnIds: readonly string[]): Promise<SessionMessageContext[]>;

  /** The usage of every message of these turns (any purpose), in no order: the calls a turn made. */
  callsOfTurns(turnIds: readonly string[]): Promise<SessionMessageUsage[]>;

  /**
   * The spend of operations (purposes that are an operation's id; the turns' own calls are in the turn report) over the sessions `where`
   * selects, in calls made in `[startedFrom, startedTo)`, grouped by aspect or operation, largest cost first. A row counts calls (one
   * per attempt) in `turns`: an attempt is not a turn, and `unpricedTurns` counts the calls left unpriced.
   */
  reportByOperation(
    where: UsageFilter,
    options: { readonly group: OperationUsageGroup; readonly startedFrom?: Date | null; readonly startedTo?: Date | null },
  ): Promise<readonly UsageRow[]>;
}
