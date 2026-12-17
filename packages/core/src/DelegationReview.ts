/**
 * Who reviews a task a delegate has finished (`delegation.review` of the session settings; docs/CONFIGURATION.md).
 * `off`: the task waits in `in_review` for a person. `reviewer`: the reviewer agent runs on it.
 */
export const DelegationReviewMode = { Off: "off", Reviewer: "reviewer" } as const;
export type DelegationReviewMode = (typeof DelegationReviewMode)[keyof typeof DelegationReviewMode];

/** Unset: `off`, because today a finished task waits in `in_review` for a person. */
export const DEFAULT_DELEGATION_REVIEW: DelegationReviewMode = DelegationReviewMode.Off;
