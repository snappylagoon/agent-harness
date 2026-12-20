
export const ISSUE_STATES = ["open", "in_progress", "in_review", "closed"] as const;
export const ISSUE_CLOSE_REASONS = ["completed", "not_planned", "duplicate"] as const;
export const ISSUE_ACTOR_KINDS = ["person", "agent"] as const;
export const ISSUE_EVENT_KINDS = ["created", "state_changed", "reopened", "assigned", "labeled", "unlabeled", "commented", "updated", "linked"] as const;
export const ISSUE_LINK_ROLES = ["origin", "worker", "reviewer"] as const;
