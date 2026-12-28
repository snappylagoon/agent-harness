import { type AiCallError, type AiMessage, AiErrorCode, aiMessageText } from "@agent-harness/core";
import { AiCallErrorKind, aiCallError } from "@agent-harness/core/Authoring";
import type { AiUsage } from "@agent-harness/core/Authoring";
import type { AiAgentContext } from "../../records/Context";
import { compactionPass } from "./Pass";
import type { CompactionIo, CompactionMade } from "./Pass";
import { CompactFailureReason, CompactStateKind } from "./Machine";

export const CompactionKind = {
  NothingToCompact: "nothing_to_compact",
  Failed: "failed",
  Compacted: "compacted",
} as const;
export type CompactionKind = (typeof CompactionKind)[keyof typeof CompactionKind];

export type CompactionOutcome =
  | { readonly kind: typeof CompactionKind.NothingToCompact }
  | { readonly kind: typeof CompactionKind.Failed; readonly error: AiCallError }
  | {
      readonly kind: typeof CompactionKind.Compacted;
      /** What the session appends to its newest turn, in order. */
      readonly messages: readonly AiMessage[];
      readonly made: CompactionMade;
      readonly summaryMessageId: string;
      readonly text: string;
      readonly covers: number;
      readonly estimatedTokensBefore: number;
      readonly estimatedTokensAfter: number;
      readonly address: string;
      readonly usage: AiUsage;
    };

/** `/compact`: one pass, whatever the size. */
export async function compactByHand(context: AiAgentContext, io: CompactionIo, options: { readonly instructions?: string | null } = {}): Promise<CompactionOutcome> {
  const pass = await compactionPass(context, io, { manual: true, instructions: options.instructions ?? null });
  const made = pass.made;
  if (made !== null) {
    return {
      kind: CompactionKind.Compacted,
      messages: pass.messages,
      made,
      summaryMessageId: made.message.id!,
      text: aiMessageText(made.message),
      covers: made.covers.length,
      estimatedTokensBefore: pass.tokensBefore,
      estimatedTokensAfter: pass.tokensAfter,
      address: made.block.address,
      usage: made.block.usage,
    };
  }
  const state = pass.state;
  if (state.kind === CompactStateKind.Cancelled) {
    return failed("the compaction was canceled", AiErrorCode.Canceled);
  }
  if ((state.kind === CompactStateKind.Short || state.kind === CompactStateKind.Failed) && state.failure.reason !== CompactFailureReason.StillTooLarge) {
    return failed(state.failure.message ?? state.failure.reason, state.failure.reason === CompactFailureReason.TokenCap ? AiErrorCode.BudgetSpent : AiErrorCode.Failed);
  }
  return { kind: CompactionKind.NothingToCompact };
}

function failed(message: string, code: AiErrorCode): CompactionOutcome {
  return { kind: CompactionKind.Failed, error: aiCallError({ kind: AiCallErrorKind.Request, code, message, retryable: false }) };
}
