import { DEFAULT_TENANT } from "./Session";
import type { Init } from "./Init";

/**
 * Who is looking at a pending approval (`approval_claims`): at most one row per ask, advisory (an answer by someone else still
 * settles the ask). The row is deleted when the ask settles, and a row past `expiresAt` counts as no claim.
 */
export type SessionApprovalClaim = {
  /** The ask record's id (`SessionApprovalAsk.id`): the primary key. */
  approvalId: string;
  tenant: string;
  claimedBy: string;
  claimedAt: Date;
  expiresAt: Date;
};

export function newSessionApprovalClaim(init: Init<SessionApprovalClaim, "approvalId" | "claimedBy" | "claimedAt" | "expiresAt">): SessionApprovalClaim {
  return { tenant: DEFAULT_TENANT, ...init };
}

/** The state of an ask's claim: no live claim, or claimed by one person. */
export const ApprovalClaimStateKind = { Unclaimed: "unclaimed", Claimed: "claimed" } as const;
export type ApprovalClaimStateKind = (typeof ApprovalClaimStateKind)[keyof typeof ApprovalClaimStateKind];

export type ApprovalClaimState =
  | { readonly kind: typeof ApprovalClaimStateKind.Unclaimed }
  | { readonly kind: typeof ApprovalClaimStateKind.Claimed; readonly claimedBy: string; readonly expiresAt: Date };

/** The state a stored row means at `now`: an expired row is unclaimed. */
export function approvalClaimState(row: SessionApprovalClaim | null, now: Date): ApprovalClaimState {
  if (row === null || row.expiresAt.getTime() <= now.getTime()) {
    return { kind: ApprovalClaimStateKind.Unclaimed };
  }
  return { kind: ApprovalClaimStateKind.Claimed, claimedBy: row.claimedBy, expiresAt: row.expiresAt };
}

/** What a claim by `person` does: take a free ask, refresh one's own, or be refused by another's live claim. */
export const ApprovalClaimStep = { Take: "take", Refresh: "refresh", Refuse: "refuse" } as const;
export type ApprovalClaimStep = (typeof ApprovalClaimStep)[keyof typeof ApprovalClaimStep];

/**
 * The transition table: unclaimed + claim -> claimed(p); claimed(p) + claim by p -> refresh; claimed(p) + claim by q before
 * expiry -> refuse (`approval_claimed`). A release by p or an expiry leads back to unclaimed (`approvalClaimState`).
 */
export function approvalClaimStep(state: ApprovalClaimState, person: string): ApprovalClaimStep {
  if (state.kind === ApprovalClaimStateKind.Unclaimed) {
    return ApprovalClaimStep.Take;
  }
  return state.claimedBy === person ? ApprovalClaimStep.Refresh : ApprovalClaimStep.Refuse;
}
