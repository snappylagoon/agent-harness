export const NoticeDecision = {
  Delivered: "delivered",
  SkippedFocused: "skipped_focused",
  SkippedDisabled: "skipped_disabled",
  SkippedUnseenDuplicate: "skipped_unseen_duplicate",
  SkippedCoalesced: "skipped_coalesced",
} as const;
export type NoticeDecision = (typeof NoticeDecision)[keyof typeof NoticeDecision];

export type NoticeDecisionRecord = {
  readonly decision: NoticeDecision;
  readonly kind: string;
  readonly eventId: string;
  readonly sessionId: string | null;
  readonly personId: string;
  readonly osClientId?: string | null;
  readonly soundClientId?: string | null;
};
