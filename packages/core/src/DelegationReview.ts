export const DelegationReviewMode = { Off: "off", Reviewer: "reviewer" } as const;
export type DelegationReviewMode = (typeof DelegationReviewMode)[keyof typeof DelegationReviewMode];

export const DEFAULT_DELEGATION_REVIEW: DelegationReviewMode = DelegationReviewMode.Off;
