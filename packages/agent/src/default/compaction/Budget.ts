import { assertNever } from "@agent-harness/protocol/Never";
import { OPERATIONS } from "@agent-harness/core/Authoring";
import { operationSettings, type OperationsSettings } from "../../records/Settings";

/** Whether a new external session receives earlier conversation history. */
export function replayHistoryOf(operations: OperationsSettings | undefined): boolean {
  return operationSettings(operations, OPERATIONS["compaction.context"].id).options.replay_history === true;
}

export const CompactTriggerMode = {
  Window: "window",
  EveryTokens: "every_tokens",
} as const;
export type CompactTriggerMode = (typeof CompactTriggerMode)[keyof typeof CompactTriggerMode];

export const MAX_RESERVE_TOKENS = 14_500;
export const RESERVE_WINDOW_SHARE = 0.1;
export const MAX_REPLY_SHARE = 0.5;
export const MIN_TRIGGER_WINDOW_SHARE = 0.25;
/** The most of the trigger that recent content and the compact block may fill together. */
export const MAX_KEPT_TRIGGER_SHARE = 0.75;

export type CompactionBudgetInput = {
  /** The model's input limit. */
  readonly window: number;
  /** The reply allowance that the settings ask for. */
  readonly reply: number;
  readonly trigger_mode: CompactTriggerMode;
  /** Also bounds the reply allowance in `every_tokens`. */
  readonly trigger_ratio: number;
  /** Required for `every_tokens`. */
  readonly trigger_tokens?: number | null;
};

export type CompactionLimits = {
  /** Compaction starts when the input is over this. */
  readonly trigger: number;
  readonly hardLimit: number;
  readonly reserve: number;
  readonly reply: number;
};

const positiveInteger = (value: number): boolean => Number.isSafeInteger(value) && value > 0;

export function compactionLimits(input: CompactionBudgetInput): CompactionLimits {
  const { window, trigger_ratio: ratio } = input;
  if (!positiveInteger(window) || !positiveInteger(input.reply)) {
    throw new Error("window and reply are positive integers");
  }
  if (!(ratio > 0 && ratio <= 1)) {
    throw new Error("trigger_ratio is a share of the window: over 0, at most 1");
  }
  const share = Math.trunc(window * ratio);
  const reply = Math.min(input.reply, Math.trunc(share * MAX_REPLY_SHARE));
  const reserve = Math.min(MAX_RESERVE_TOKENS, Math.trunc(window * RESERVE_WINDOW_SHARE));
  const hardLimit = window - reply - reserve;
  let wanted: number;
  switch (input.trigger_mode) {
    case CompactTriggerMode.Window:
      wanted = Math.max(share - reply - reserve, Math.trunc(window * MIN_TRIGGER_WINDOW_SHARE));
      break;
    case CompactTriggerMode.EveryTokens: {
      const tokens = input.trigger_tokens;
      if (tokens === undefined || tokens === null || !positiveInteger(tokens)) {
        throw new Error("trigger_mode every_tokens requires trigger_tokens, a positive integer");
      }
      wanted = Math.min(tokens, hardLimit);
      break;
    }
    default:
      return assertNever(input.trigger_mode, "trigger mode");
  }
  return { trigger: wanted, hardLimit, reserve, reply };
}

/** The limits of a window under the stored compaction options. `every_tokens` with no size works as `window`. */
export function compactionLimitsOf(
  options: { readonly trigger_mode?: string; readonly trigger_ratio?: number; readonly trigger_tokens?: number | null },
  window: number,
  reply: number,
): CompactionLimits {
  const tokens = options.trigger_tokens ?? null;
  return compactionLimits({
    window,
    reply,
    trigger_mode: options.trigger_mode === CompactTriggerMode.EveryTokens && tokens !== null ? CompactTriggerMode.EveryTokens : CompactTriggerMode.Window,
    trigger_ratio: options.trigger_ratio ?? 0.95,
    trigger_tokens: tokens,
  });
}

/** The reason these sizes are rejected, or null. */
export function compactionSizesProblem(
  trigger: number,
  sizes: { readonly recent_tokens: number; readonly block_max_tokens: number },
): string | null {
  const kept = sizes.recent_tokens + sizes.block_max_tokens;
  const most = Math.trunc(trigger * MAX_KEPT_TRIGGER_SHARE);
  return kept <= most
    ? null
    : `recent_tokens + block_max_tokens is ${kept}; with a trigger of ${trigger} tokens it must be at most ${most}, or compaction leaves no free space`;
}
