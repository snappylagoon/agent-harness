// The feed event kinds this UI reads, spelled once. The wire contract is `FEED_KINDS` of `@agent-harness/protocol`; this is the
// subset the chat acts on (`tests/app/Feed.test.ts` checks every name against that list). A kind the UI does not know is ignored.
export const FeedKind = {
  turnStarted: "turn.started",
  turnEnded: "turn.ended",
  turnSuspended: "turn.suspended",
  turnResumed: "turn.resumed",
  messageAppended: "message.appended",
  modelDelta: "model.delta",
  modelRequested: "model.requested",
  modelGenerated: "model.generated",
  modelRetrying: "model.retrying",
  modelFailed: "model.failed",
  toolCallsRequested: "tool.calls_requested",
  toolApprovalRequested: "tool.approval_requested",
  toolApprovalAccepted: "tool.approval_accepted",
  toolApprovalDenied: "tool.approval_denied",
  askRequested: "ask.requested",
  askAnswered: "ask.answered",
  askDeclined: "ask.declined",
  askExpired: "ask.expired",
  toolStarted: "tool.started",
  toolResult: "tool.result",
  turnPersisted: "turn.persisted",
  turnSeparator: "turn.separator",
  skillLoaded: "skill.loaded",
  skillToolsChecked: "skill.tools_checked",
  feedEnd: "feed.end",
  feedGap: "feed.gap",
} as const;

export type FeedKindName = (typeof FeedKind)[keyof typeof FeedKind];
