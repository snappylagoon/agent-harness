import type { SessionApprovalClaim } from "../records";

export type ApprovalClaimOutcome = "claimed" | "refreshed" | "taken";

export interface IApprovalClaimRepository {
  get(approvalId: string): Promise<SessionApprovalClaim | null>;

  claim(approvalId: string, person: string, now: Date, expiresAt: Date): Promise<{ readonly outcome: ApprovalClaimOutcome; readonly claim: SessionApprovalClaim }>;

  release(approvalId: string, person: string): Promise<boolean>;

  ofApprovals(approvalIds: readonly string[]): Promise<readonly SessionApprovalClaim[]>;

  deleteOf(approvalId: string): Promise<void>;
}
