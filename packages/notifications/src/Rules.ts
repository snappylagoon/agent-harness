/**
 * The rules table: which bus events notify a person, and as what. A rule is an event type pattern, a condition on the
 * payload, a kind and a recipient resolver; the title is the kind's fixed one. A match carries ids only, never content.
 */

import { AiTurnOutcome, NOTIFICATION_TITLES, NotificationKind } from "@agent-harness/agent";
import { type BusEvent, EventType, matchTopic } from "@agent-harness/event-bus";
import { SESSION_LIFECYCLE_NOTICES } from "@agent-harness/protocol/NotificationKinds";

export type NotificationMatch = {
  kind: NotificationKind;
  title: string;
  sessionId: string | null;
  /** The recipients rule resolver of the matched rule. */
  recipients: Recipients | RecipientResolver;
  /** The de-duplication key: the ask id for a waiting kind, the session id for a turn kind, the issue id for an issue kind. */
  subject: string;
};

/** The person id of a single-person host (the desktop app): the owner of everything when no recipient context knows better. */
export const LOCAL_PERSON_ID = "local";

/** Named recipient resolvers of a rule. */
export const Recipients = {
  Owner: "owner",
  EligibleApprovers: "eligible_approvers",
  IssueAssignee: "issue_assignee",
  IssueParticipants: "issue_participants",
} as const;
export type Recipients = (typeof Recipients)[keyof typeof Recipients];

export type RecipientIssue = { assigneeKind: string | null; assigneeRef: string | null; createdBy: string | null };

/** What the host injects so the package stays storage-free. Every member is optional: a missing one resolves to the local person. */
export type RecipientContext = {
  /** The owner of a session, or null when unknown or ownerless. */
  ownerOf?: (sessionId: string) => Promise<string | null>;
  /** The people who may answer the approval of this event (a `turn.waiting` of reason approval). */
  eligibleApproversOf?: (event: BusEvent, sessionId: string | null) => Promise<readonly string[]>;
  issueOf?: (issueId: string) => Promise<RecipientIssue | null>;
};

export type RecipientResolver = (event: BusEvent, ctx: RecipientContext) => Promise<readonly string[]>;

export type NotificationRule = {
  /** A topic pattern of the event type. */
  pattern: string;
  when: (data: Record<string, unknown>) => boolean;
  kind: NotificationKind;
  /** Who is notified: a named resolver or a function. Default: the owner. */
  recipients?: Recipients | RecipientResolver;
  /** The event is not about a session (an issue event): the match has no session. */
  sessionless?: boolean;
  /** The de-duplication key of an event that matched. */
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
  { pattern: EventType.TurnEnded, when: (data) => data["state"] === AiTurnOutcome.Completed, kind: NotificationKind.TurnFinished, subjectOf: sessionSubject },
  { pattern: EventType.TurnFailed, when: always, kind: NotificationKind.TurnFailed, subjectOf: sessionSubject },
  { pattern: EventType.TurnCancelled, when: always, kind: NotificationKind.TurnFailed, subjectOf: sessionSubject },
  { pattern: EventType.SelfEditApprovalRequested, when: always, kind: NotificationKind.SelfEditApproval, subjectOf: approvalSubject },
  { pattern: EventType.IssueAssigned, when: (data) => data["assignee_kind"] === ASSIGNEE_PERSON, kind: NotificationKind.IssueAssigned, recipients: Recipients.IssueAssignee, sessionless: true, subjectOf: issueSubject },
  { pattern: EventType.IssueCommented, when: always, kind: NotificationKind.IssueCommented, recipients: Recipients.IssueParticipants, sessionless: true, subjectOf: issueSubject },
];

/** Every pattern the rules listen to: the filter of the service's consumer. */
export const NOTIFICATION_TOPICS: readonly string[] = [...new Set(NOTIFICATION_RULES.map((rule) => rule.pattern))];

/** Kinds whose burst inside the coalescing window becomes one notification (a person needs each approval, not each finished delegate). */
export const COALESCED_KINDS: ReadonlySet<NotificationKind> = new Set([NotificationKind.TurnFinished, NotificationKind.TurnFailed]);

/** The notification `event` asks for, or null when no rule matches. The first matching rule wins. */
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
  /** The person the issue was assigned to, minus the actor. */
  [Recipients.IssueAssignee]: async (event) => {
    const actor = text(event.data["actor_id"]);
    return event.data["assignee_kind"] === ASSIGNEE_PERSON ? without([text(event.data["assignee_ref"]) ?? ""].filter((ref) => ref !== ""), actor) : [];
  },
  /** The assignee (when a person) and the creator, minus the actor. */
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

/** The people a match notifies: its resolver run over the event and the host's context. Pure apart from the context's reads. */
export async function resolveRecipients(match: Pick<NotificationMatch, "recipients">, event: BusEvent, ctx: RecipientContext = {}): Promise<readonly string[]> {
  const resolver = typeof match.recipients === "function" ? match.recipients : RESOLVERS[match.recipients];
  return [...new Set(await resolver(event, ctx))];
}
