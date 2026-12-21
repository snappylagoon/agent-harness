
import { AiTurnOutcome, NOTIFICATION_TITLES, NotificationKind } from "@agent-harness/agent";
import { type BusEvent, EventType, matchTopic } from "@agent-harness/event-bus";
import { SESSION_LIFECYCLE_NOTICES } from "@agent-harness/protocol/NotificationKinds";
import { WireTurnState } from "@agent-harness/protocol";

export type NotificationMatch = {
  kind: NotificationKind;
  title: string;
  sessionId: string | null;
  recipients: Recipients | RecipientResolver;
  subject: string;
};

export const LOCAL_PERSON_ID = "local";

export const Recipients = {
  Owner: "owner",
  EligibleApprovers: "eligible_approvers",
  IssueAssignee: "issue_assignee",
  IssueParticipants: "issue_participants",
} as const;
export type Recipients = (typeof Recipients)[keyof typeof Recipients];

export type RecipientIssue = { assigneeKind: string | null; assigneeRef: string | null; createdBy: string | null };

export type RecipientContext = {
  ownerOf?: (sessionId: string) => Promise<string | null>;
  eligibleApproversOf?: (event: BusEvent, sessionId: string | null) => Promise<readonly string[]>;
  issueOf?: (issueId: string) => Promise<RecipientIssue | null>;
};

export type RecipientResolver = (event: BusEvent, ctx: RecipientContext) => Promise<readonly string[]>;

export type NotificationRule = {
  pattern: string;
  when: (data: Record<string, unknown>) => boolean;
  kind: NotificationKind;
  recipients?: Recipients | RecipientResolver;
  sessionless?: boolean;
  subjectOf: (event: BusEvent, sessionId: string | null) => string;
};

const WAITING_REASON = { Approval: "approval", Question: "question" } as const;

const ASSIGNEE_PERSON = "person";

const text = (value: unknown): string | null => (typeof value === "string" && value !== "" ? value : null);
const always = (): boolean => true;
const waitingSubject = (event: BusEvent, sessionId: string | null): string =>
  text(event.data["ask_id"]) ?? text(event.data["turn_id"]) ?? sessionId ?? event.id;
const approvalSubject = (event: BusEvent): string => text(event.data["approval_id"]) ?? event.id;
const issueSubject = (event: BusEvent): string => text(event.data["issue_id"]) ?? event.id;
const sessionSubject = (event: BusEvent, sessionId: string | null): string => sessionId ?? event.id;

export const NOTIFICATION_RULES: readonly NotificationRule[] = [
  { pattern: EventType.SessionApprovalAsked, when: always, kind: NotificationKind.ApprovalNeeded, recipients: Recipients.EligibleApprovers, subjectOf: waitingSubject },
  { pattern: EventType.TurnWaiting, when: (data) => data["reason"] === WAITING_REASON.Approval && data["suspended"] !== true, kind: NotificationKind.ApprovalNeeded, recipients: Recipients.EligibleApprovers, subjectOf: waitingSubject },
  { pattern: EventType.SessionQuestionAsked, when: always, kind: NotificationKind.QuestionWaiting, subjectOf: waitingSubject },
  { pattern: EventType.TurnWaiting, when: (data) => data["reason"] === WAITING_REASON.Question && data["suspended"] !== true, kind: NotificationKind.QuestionWaiting, subjectOf: waitingSubject },
  ...SESSION_LIFECYCLE_NOTICES.map((kind): NotificationRule => ({
    pattern: EventType.SessionHookObserved, when: (data) => data["kind"] === kind, kind, subjectOf: (event) => event.id,
  })),
  { pattern: EventType.TurnEnded, when: (data) => data["state"] === WireTurnState.FinalAnswer || data["state"] === AiTurnOutcome.Completed, kind: NotificationKind.TurnFinished, subjectOf: sessionSubject },
  { pattern: EventType.TurnEnded, when: (data) => data["state"] === WireTurnState.Exhausted || data["state"] === WireTurnState.TimedOut, kind: NotificationKind.TurnFailed, subjectOf: sessionSubject },
  { pattern: EventType.TurnFailed, when: always, kind: NotificationKind.TurnFailed, subjectOf: sessionSubject },
  { pattern: EventType.TurnCancelled, when: always, kind: NotificationKind.TurnFailed, subjectOf: sessionSubject },
  { pattern: EventType.SelfEditApprovalRequested, when: always, kind: NotificationKind.SelfEditApproval, subjectOf: approvalSubject },
  { pattern: EventType.IssueAssigned, when: (data) => data["assignee_kind"] === ASSIGNEE_PERSON, kind: NotificationKind.IssueAssigned, recipients: Recipients.IssueAssignee, sessionless: true, subjectOf: issueSubject },
  { pattern: EventType.IssueCommented, when: always, kind: NotificationKind.IssueCommented, recipients: Recipients.IssueParticipants, sessionless: true, subjectOf: issueSubject },
];

export const NOTIFICATION_TOPICS: readonly string[] = [...new Set(NOTIFICATION_RULES.map((rule) => rule.pattern))];

export const COALESCED_KINDS: ReadonlySet<NotificationKind> = new Set([NotificationKind.TurnFinished, NotificationKind.TurnFailed]);

export function matchRules(event: BusEvent, rules: readonly NotificationRule[] = NOTIFICATION_RULES): NotificationMatch | null {
  const eventSession = text(event.data["session_id"]) ?? event.subject;
  for (const rule of rules) {
    if (matchTopic(rule.pattern, event.type) && rule.when(event.data)) {
      const sessionId = rule.sessionless === true ? null : eventSession;
      return { kind: rule.kind, title: NOTIFICATION_TITLES[rule.kind], sessionId, subject: rule.subjectOf(event, sessionId), recipients: rule.recipients ?? Recipients.Owner };
    }
  }
  return null;
}

const without = (people: readonly string[], actor: string | null): string[] => [...new Set(people)].filter((person) => person !== actor);

const RESOLVERS: Record<Recipients, RecipientResolver> = {
  [Recipients.Owner]: async (event, ctx) => {
    const sessionId = text(event.data["session_id"]) ?? event.subject;
    const owner = sessionId === null || ctx.ownerOf === undefined ? null : await ctx.ownerOf(sessionId);
    return [owner ?? (event.type === EventType.SessionHookObserved ? text(event.data["owner_id"]) : null) ?? LOCAL_PERSON_ID];
  },
  [Recipients.EligibleApprovers]: async (event, ctx) => {
    const sessionId = text(event.data["session_id"]) ?? event.subject;
    return ctx.eligibleApproversOf === undefined ? RESOLVERS[Recipients.Owner](event, ctx) : await ctx.eligibleApproversOf(event, sessionId);
  },
  [Recipients.IssueAssignee]: async (event) => {
    const actor = text(event.data["actor_id"]);
    return event.data["assignee_kind"] === ASSIGNEE_PERSON ? without([text(event.data["assignee_ref"]) ?? ""].filter((ref) => ref !== ""), actor) : [];
  },
  [Recipients.IssueParticipants]: async (event, ctx) => {
    const issueId = text(event.data["issue_id"]);
    const issue = issueId === null || ctx.issueOf === undefined ? null : await ctx.issueOf(issueId);
    if (issue === null) {
      return [];
    }
    const people = [issue.assigneeKind === ASSIGNEE_PERSON ? issue.assigneeRef : null, issue.createdBy].filter((ref): ref is string => typeof ref === "string" && ref !== "");
    return without(people, text(event.data["actor_id"]));
  },
};

export async function resolveRecipients(match: Pick<NotificationMatch, "recipients">, event: BusEvent, ctx: RecipientContext = {}): Promise<readonly string[]> {
  const resolver = typeof match.recipients === "function" ? match.recipients : RESOLVERS[match.recipients];
  return [...new Set(await resolver(event, ctx))];
}
