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

export const DEFAULT_SOUND_NOTICES = [
  NotificationKind.QuestionWaiting, NotificationKind.ApprovalNeeded,
  NotificationKind.TurnFinished, NotificationKind.TurnFailed, NotificationKind.SubagentFinished,
] as const;
export type DefaultSoundNotice = (typeof DEFAULT_SOUND_NOTICES)[number];
export function hasDefaultSound(kind: NotificationKind): kind is DefaultSoundNotice {
  return DEFAULT_SOUND_NOTICES.some((notice) => notice === kind);
}

export const HookSound = { Off: "off", Default: "sound_default", Chime: "sound_chime", Bell: "sound_bell", Custom: "sound_custom" } as const;
export type HookSound = (typeof HookSound)[keyof typeof HookSound];

export const HOOK_SOUND_CHANNELS = [HookSound.Custom, HookSound.Bell, HookSound.Chime, HookSound.Default] as const;
export function selectedHookSound(channels: Readonly<Record<string, boolean>> | undefined): HookSound {
  return HOOK_SOUND_CHANNELS.find((channel) => channels?.[channel]) ?? HookSound.Off;
}

export const SOUND_WHEN_FOCUSED_CHANNEL = "sound_when_focused" as const;

export function playsSoundWhenFocused(channels: Readonly<Record<string, boolean>> | undefined): boolean {
  return channels?.[SOUND_WHEN_FOCUSED_CHANNEL] === true;
}

export const NotificationSessionKind = { Chat: "chat", Council: "council", Project: "project", SubAgent: "sub_agent" } as const;
export type NotificationSessionKind = (typeof NotificationSessionKind)[keyof typeof NotificationSessionKind];
export const NOTIFICATION_SESSION_KINDS = Object.values(NotificationSessionKind) as [NotificationSessionKind, ...NotificationSessionKind[]];
