import type { SessionApprovalClaim } from "../records";

/** What `claim` did: a new claim (first, or taking over an expired one), a refresh by the same person, or a refusal by a live claim. */
export type ApprovalClaimOutcome = "claimed" | "refreshed" | "taken";

/** `IApprovalClaimRepository`: who looks at a pending ask (`records/ApprovalClaim.ts`), one row per ask. */
export interface IApprovalClaimRepository {
  /** The ask's row, expired or not: the caller reads `expiresAt` against its clock. */
  get(approvalId: string): Promise<SessionApprovalClaim | null>;

  /**
   * Compare-and-set: the insert wins once, a takeover of an expired row is one conditional update, so two claimers give one winner.
   * `taken`: someone else holds a live claim (`claim` is theirs).
   */
  claim(approvalId: string, person: string, now: Date, expiresAt: Date): Promise<{ readonly outcome: ApprovalClaimOutcome; readonly claim: SessionApprovalClaim }>;

  /** Remove the claim when `person` holds it: whether it was removed. */
  release(approvalId: string, person: string): Promise<boolean>;

  /** The rows of these asks, in one read. */
  ofApprovals(approvalIds: readonly string[]): Promise<readonly SessionApprovalClaim[]>;

  /** Remove the ask's row, whoever holds it (the ask settled). */
  deleteOf(approvalId: string): Promise<void>;
}
