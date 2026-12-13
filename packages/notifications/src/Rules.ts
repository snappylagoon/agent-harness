/**
 * The rules table: which bus events notify a person, and as what. A rule is an event type pattern, a condition on the
 * payload and a kind; the title is the kind's fixed one. A match carries ids only, never content.
 */

import { AiTurnOutcome, NOTIFICATION_TITLES, NotificationKind } from "@agent-harness/agent";
import { type BusEvent, EventType, matchTopic } from "@agent-harness/event-bus";

export type NotificationMatch = {
  kind: NotificationKind;
  title: string;
  sessionId: string | null;
  /** The de-duplication key: the ask id for a waiting kind, the session id for a turn kind. */
  subject: string;
};

export type NotificationRule = {
  /** A topic pattern of the event type. */
  pattern: string;
  when: (data: Record<string, unknown>) => boolean;
  kind: NotificationKind;
  /** The de-duplication key of an event that matched. */
  subjectOf: (event: BusEvent, sessionId: string | null) => string;
};

const WAITING_REASON = { Approval: "approval", Question: "question" } as const;

const text = (value: unknown): string | null => (typeof value === "string" && value !== "" ? value : null);
const always = (): boolean => true;
const waitingSubject = (event: BusEvent, sessionId: string | null): string =>
  text(event.data["ask_id"]) ?? text(event.data["turn_id"]) ?? sessionId ?? event.id;
const approvalSubject = (event: BusEvent): string => text(event.data["approval_id"]) ?? event.id;
const sessionSubject = (event: BusEvent, sessionId: string | null): string => sessionId ?? event.id;

export const NOTIFICATION_RULES: readonly NotificationRule[] = [
  { pattern: EventType.TurnWaiting, when: (data) => data["reason"] === WAITING_REASON.Approval, kind: NotificationKind.ApprovalNeeded, subjectOf: waitingSubject },
  { pattern: EventType.TurnWaiting, when: (data) => data["reason"] === WAITING_REASON.Question, kind: NotificationKind.QuestionWaiting, subjectOf: waitingSubject },
  { pattern: EventType.TurnEnded, when: (data) => data["state"] === AiTurnOutcome.Completed, kind: NotificationKind.TurnFinished, subjectOf: sessionSubject },
  { pattern: EventType.TurnFailed, when: always, kind: NotificationKind.TurnFailed, subjectOf: sessionSubject },
  { pattern: EventType.TurnCancelled, when: always, kind: NotificationKind.TurnFailed, subjectOf: sessionSubject },
  { pattern: EventType.SelfEditApprovalRequested, when: always, kind: NotificationKind.SelfEditApproval, subjectOf: approvalSubject },
];

/** Every pattern the rules listen to: the filter of the service's consumer. */
export const NOTIFICATION_TOPICS: readonly string[] = [...new Set(NOTIFICATION_RULES.map((rule) => rule.pattern))];

/** Kinds whose burst inside the coalescing window becomes one notification (a person needs each approval, not each finished delegate). */
export const COALESCED_KINDS: ReadonlySet<NotificationKind> = new Set([NotificationKind.TurnFinished, NotificationKind.TurnFailed]);

/** The notification `event` asks for, or null when no rule matches. The first matching rule wins. */
export function matchRules(event: BusEvent, rules: readonly NotificationRule[] = NOTIFICATION_RULES): NotificationMatch | null {
  const sessionId = text(event.data["session_id"]) ?? event.subject;
  for (const rule of rules) {
    if (matchTopic(rule.pattern, event.type) && rule.when(event.data)) {
      return { kind: rule.kind, title: NOTIFICATION_TITLES[rule.kind], sessionId, subject: rule.subjectOf(event, sessionId) };
    }
  }
  return null;
}
