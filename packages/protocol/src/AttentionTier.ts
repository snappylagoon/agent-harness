import { assertNever } from "./Never";
import { STALE_LIMIT_SECONDS, WireTurnState, type AssignmentMoment } from "./AssignmentState";

export const AttentionTier = {
  NeedsInput: "needs_input",
  RecentlyDone: "recently_done",
  Working: "working",
  Stale: "stale",
  Idle: "idle",
} as const;
export type AttentionTier = (typeof AttentionTier)[keyof typeof AttentionTier];

export const ATTENTION_TIER_ORDER: readonly AttentionTier[] = [
  AttentionTier.NeedsInput,
  AttentionTier.RecentlyDone,
  AttentionTier.Working,
  AttentionTier.Stale,
  AttentionTier.Idle,
];

export const ATTENTION_DECAY_SECONDS = 1800;

export const ATTENTION_STAMP_MIN_SECONDS = 10;

export type AttentionTierInput = {
  readonly turnState: WireTurnState | null;
  readonly pendingApprovals: number;
  readonly endedAt: AssignmentMoment | null;
  readonly viewedAt: AssignmentMoment | null;
  readonly lastActivityAt: AssignmentMoment;
  readonly restored: boolean;
  readonly now: AssignmentMoment;
};

function ms(moment: AssignmentMoment): number {
  return typeof moment === "string" ? Date.parse(moment) : moment.getTime();
}

export function attentionTier(input: AttentionTierInput): AttentionTier {
  const { turnState } = input;
  const quietMs = ms(input.now) - ms(input.lastActivityAt);
  if (input.restored && quietMs >= ATTENTION_DECAY_SECONDS * 1000) {
    return AttentionTier.Stale;
  }
  if (turnState === null) {
    return AttentionTier.Idle;
  }
  const waiting = input.pendingApprovals > 0;
  switch (turnState) {
    case WireTurnState.Pending:
      return waiting ? AttentionTier.NeedsInput : AttentionTier.Working;
    case WireTurnState.Running:
    case WireTurnState.AwaitingTool:
      if (waiting) {
        return AttentionTier.NeedsInput;
      }
      return quietMs > STALE_LIMIT_SECONDS * 1000 ? AttentionTier.Stale : AttentionTier.Working;
    case WireTurnState.AwaitingApproval:
    case WireTurnState.AwaitingInput:
      return AttentionTier.NeedsInput;
    case WireTurnState.FinalAnswer: {
      if (input.endedAt === null) {
        return AttentionTier.Idle;
      }
      const unseen = input.viewedAt === null || ms(input.endedAt) > ms(input.viewedAt);
      const recent = ms(input.now) - ms(input.endedAt) < ATTENTION_DECAY_SECONDS * 1000;
      return unseen && recent ? AttentionTier.RecentlyDone : AttentionTier.Idle;
    }
    case WireTurnState.Failed:
    case WireTurnState.Exhausted:
    case WireTurnState.TimedOut:
    case WireTurnState.Canceled:
      return AttentionTier.Idle;
    default:
      return assertNever(turnState, "turn state");
  }
}

export type AttentionStamp = { readonly tier: AttentionTier; readonly stampedAt: AssignmentMoment };

export function stampNext(prev: AttentionStamp | null, tier: AttentionTier, now: AssignmentMoment): AttentionStamp {
  if (prev !== null && prev.tier === tier && ms(now) - ms(prev.stampedAt) < ATTENTION_STAMP_MIN_SECONDS * 1000) {
    return prev;
  }
  return { tier, stampedAt: now };
}

export type AttentionSortKey = { readonly id: string; readonly tier: AttentionTier; readonly lastActivityAt: AssignmentMoment };

export function compareAttention(a: AttentionSortKey, b: AttentionSortKey): number {
  const byTier = ATTENTION_TIER_ORDER.indexOf(a.tier) - ATTENTION_TIER_ORDER.indexOf(b.tier);
  if (byTier !== 0) {
    return byTier;
  }
  const byActivity = ms(b.lastActivityAt) - ms(a.lastActivityAt);
  if (byActivity !== 0) {
    return byActivity;
  }
  return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
}
