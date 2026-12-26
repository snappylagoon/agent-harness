export const AssignmentReviewMode = { Off: "off", Reviewer: "reviewer" } as const;
export type AssignmentReviewMode = (typeof AssignmentReviewMode)[keyof typeof AssignmentReviewMode];

export const DEFAULT_ASSIGNMENT_REVIEW: AssignmentReviewMode = AssignmentReviewMode.Off;
