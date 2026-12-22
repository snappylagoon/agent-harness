import type { SessionMessageContext, SessionPromptSnapshot, SessionMessageUsage, SessionUsageItem } from "../records";
import type { UsageFilter, UsageRow } from "./Turns";

export const OperationUsageGroup = { Aspect: "aspect", Operation: "operation" } as const;
export type OperationUsageGroup = (typeof OperationUsageGroup)[keyof typeof OperationUsageGroup];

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

export function usageTotalsComplete(totals: UsageTotals): boolean {
  return totals.unpricedMessages === 0;
}

export interface ISessionUsageRepository {
  record(usage: SessionMessageUsage, items: readonly SessionUsageItem[]): Promise<boolean>;

  remove(turnId: string, messageId: string): Promise<void>;

  totalsOfTurns(turnIds: readonly string[]): Promise<UsageTotals>;

  recordContext(context: SessionMessageContext): Promise<void>;

  contextsOfTurns(turnIds: readonly string[]): Promise<SessionMessageContext[]>;

  /** Idempotent: an existing (tenant, digest) row is kept as it is. */
  recordPromptSnapshot(snapshot: SessionPromptSnapshot): Promise<void>;

  promptSnapshot(tenant: string, digest: string): Promise<SessionPromptSnapshot | null>;

  callsOfTurns(turnIds: readonly string[]): Promise<SessionMessageUsage[]>;

  reportByOperation(
    where: UsageFilter,
    options: { readonly group: OperationUsageGroup; readonly startedFrom?: Date | null; readonly startedTo?: Date | null },
  ): Promise<readonly UsageRow[]>;
}
