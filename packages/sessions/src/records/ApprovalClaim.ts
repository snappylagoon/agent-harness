import { DEFAULT_TENANT } from "./Session";
import type { Init } from "./Init";

export type SessionApprovalClaim = {
  approvalId: string;
  tenant: string;
  claimedBy: string;
  claimedAt: Date;
  expiresAt: Date;
};

export function newSessionApprovalClaim(init: Init<SessionApprovalClaim, "approvalId" | "claimedBy" | "claimedAt" | "expiresAt">): SessionApprovalClaim {
  return { tenant: DEFAULT_TENANT, ...init };
}

export const ApprovalClaimStateKind = { Unclaimed: "unclaimed", Claimed: "claimed" } as const;
export type ApprovalClaimStateKind = (typeof ApprovalClaimStateKind)[keyof typeof ApprovalClaimStateKind];

export type ApprovalClaimState =
  | { readonly kind: typeof ApprovalClaimStateKind.Unclaimed }
  | { readonly kind: typeof ApprovalClaimStateKind.Claimed; readonly claimedBy: string; readonly expiresAt: Date };

export function approvalClaimState(row: SessionApprovalClaim | null, now: Date): ApprovalClaimState {
  if (row === null || row.expiresAt.getTime() <= now.getTime()) {
    return { kind: ApprovalClaimStateKind.Unclaimed };
  }
  return { kind: ApprovalClaimStateKind.Claimed, claimedBy: row.claimedBy, expiresAt: row.expiresAt };
}

export const ApprovalClaimStep = { Take: "take", Refresh: "refresh", Refuse: "refuse" } as const;
export type ApprovalClaimStep = (typeof ApprovalClaimStep)[keyof typeof ApprovalClaimStep];

export function approvalClaimStep(state: ApprovalClaimState, person: string): ApprovalClaimStep {
  if (state.kind === ApprovalClaimStateKind.Unclaimed) {
    return ApprovalClaimStep.Take;
  }
  return state.claimedBy === person ? ApprovalClaimStep.Refresh : ApprovalClaimStep.Refuse;
}
