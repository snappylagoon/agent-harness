export const NotificationKind = {
  ApprovalNeeded: "approval_needed",
  QuestionWaiting: "question_waiting",
  TurnFinished: "turn_finished",
  TurnFailed: "turn_failed",
  SessionStarted: "session_started",
  SessionClosed: "session_closed",
  SubagentStarted: "subagent_started",
  SubagentQuestion: "subagent_question_received",
  SubagentFinished: "subagent_finished",
  SelfEditApproval: "self_edit_approval",
  EventsLost: "events_lost",
  IssueAssigned: "issue_assigned",
  IssueCommented: "issue_commented",
} as const;
export type NotificationKind = (typeof NotificationKind)[keyof typeof NotificationKind];

export const SESSION_LIFECYCLE_NOTICES = [
  NotificationKind.SessionStarted, NotificationKind.SessionClosed, NotificationKind.SubagentStarted,
  NotificationKind.SubagentQuestion, NotificationKind.SubagentFinished,
] as const;

export const SESSION_HOOK_NOTICES = [
  NotificationKind.SessionStarted, NotificationKind.SessionClosed,
  NotificationKind.QuestionWaiting, NotificationKind.ApprovalNeeded,
  NotificationKind.TurnFinished, NotificationKind.TurnFailed,
  NotificationKind.SubagentStarted, NotificationKind.SubagentQuestion, NotificationKind.SubagentFinished,
] as const;
export type SessionHookNotice = (typeof SESSION_HOOK_NOTICES)[number];

// These choice keys fit the existing per-person, per-channel preference store.
export const HookSound = { Off: "off", Chime: "sound_chime", Bell: "sound_bell" } as const;
export type HookSound = (typeof HookSound)[keyof typeof HookSound];
