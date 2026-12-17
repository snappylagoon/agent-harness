/**
 * The vocabularies of issues on the wire. The contract is browser-safe and imports no other package (the core imports it), so the values
 * are spelled here and `tests/protocol/Issues.test.ts` keeps them equal to the core's tables (`core/src/Issues.ts`).
 */

export const ISSUE_STATES = ["open", "in_progress", "in_review", "closed"] as const;
export const ISSUE_CLOSE_REASONS = ["completed", "not_planned", "duplicate"] as const;
export const ISSUE_ACTOR_KINDS = ["person", "agent"] as const;
export const ISSUE_EVENT_KINDS = ["created", "state_changed", "reopened", "assigned", "labeled", "unlabeled", "commented", "updated", "linked"] as const;
export const ISSUE_LINK_ROLES = ["origin", "worker", "reviewer"] as const;
