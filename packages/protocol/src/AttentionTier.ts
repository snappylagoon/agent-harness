import { assertNever } from "./Never";
import { STALE_LIMIT_SECONDS, WireTurnState, type DelegateMoment } from "./DelegateState";

/**
 * How much a session asks for the person's attention, as the session list sorts it (Smart sort). One pure function for the
 * host and the app, no I/O, the clock comes in as `now`. The table is in docs/AGENT_SESSIONS.md ("Attention tiers").
 */
export const AttentionTier = {
  /** A person must answer: an approval is pending, or the turn waits for input. */
  NeedsInput: "needs_input",
  /** The turn ended with a final answer the person has not looked at, less than `ATTENTION_DECAY_SECONDS` ago. */
  RecentlyDone: "recently_done",
  /** A turn is queued, running or waiting on a tool. */
  Working: "working",
  /** Nothing is known to be live: a quiet running turn, or a restored row that decayed. */
  Stale: "stale",
  /** Nothing asks for attention. */
  Idle: "idle",
} as const;
export type AttentionTier = (typeof AttentionTier)[keyof typeof AttentionTier];

/** The display order of Smart sort, first to last. */
export const ATTENTION_TIER_ORDER: readonly AttentionTier[] = [
  AttentionTier.NeedsInput,
  AttentionTier.RecentlyDone,
  AttentionTier.Working,
  AttentionTier.Stale,
  AttentionTier.Idle,
];

/** A restored row decays to `stale` after this long without activity; a final answer stays `recently_done` for the same time. */
export const ATTENTION_DECAY_SECONDS = 1800;

/** A stamp of an unchanged tier is not rewritten before this many seconds have passed. */
export const ATTENTION_STAMP_MIN_SECONDS = 10;

export type AttentionTierInput = {
  /** The newest turn's state; null when the session has no turn. */
  readonly turnState: WireTurnState | null;
  readonly pendingApprovals: number;
  /** When the newest turn ended; null while it is open. */
  readonly endedAt: DelegateMoment | null;
  /** When the viewer last opened the session; null when never. */
  readonly viewedAt: DelegateMoment | null;
  /** The newest sign of life of the session. */
  readonly lastActivityAt: DelegateMoment;
  /** True until a live event confirmed the row (the host read it from storage after a start). */
  readonly restored: boolean;
  readonly now: DelegateMoment;
};

function ms(moment: DelegateMoment): number {
  return typeof moment === "string" ? Date.parse(moment) : moment.getTime();
}

/**
 * The tier of a session. A pending approval makes an open turn `needs_input`. A running turn with no activity for
 * `STALE_LIMIT_SECONDS` is `stale`. A restored row (not confirmed by a live event) is `stale` once it has been quiet for
 * `ATTENTION_DECAY_SECONDS`, whatever its turn state: that includes a restored row that still waits for input, because
 * the host cannot know the wait is still open. Exactly 30:00 is stale, 29:59 is not.
 */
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

export type AttentionStamp = { readonly tier: AttentionTier; readonly stampedAt: DelegateMoment };

/** The stamp to store: the previous one while the tier is unchanged and younger than `ATTENTION_STAMP_MIN_SECONDS`, else a new one. */
export function stampNext(prev: AttentionStamp | null, tier: AttentionTier, now: DelegateMoment): AttentionStamp {
  if (prev !== null && prev.tier === tier && ms(now) - ms(prev.stampedAt) < ATTENTION_STAMP_MIN_SECONDS * 1000) {
    return prev;
  }
  return { tier, stampedAt: now };
}

export type AttentionSortKey = { readonly id: string; readonly tier: AttentionTier; readonly lastActivityAt: DelegateMoment };

/** Smart sort: tier order, then newest activity first, then id. */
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
