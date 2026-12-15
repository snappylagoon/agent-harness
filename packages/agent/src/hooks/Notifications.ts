import { AiAgentEventKind } from "../events/Kinds";
import type { AiAgentEvent } from "../events/Kinds";
import { AiTurnOutcome } from "../records/Outcome";
import type { HookFields } from "./Descriptor";
import { HookEvent } from "./Names";
import type { TurnHooks } from "./TurnHooks";

/** What a notification is about. Wire values. */
export const NotificationKind = {
  ApprovalNeeded: "approval_needed",
  QuestionWaiting: "question_waiting",
  TurnFinished: "turn_finished",
  TurnFailed: "turn_failed",
  SelfEditApproval: "self_edit_approval",
  EventsLost: "events_lost",
  IssueAssigned: "issue_assigned",
  IssueCommented: "issue_commented",
} as const;
export type NotificationKind = (typeof NotificationKind)[keyof typeof NotificationKind];

/** The title of each kind: short, fixed, no content. */
export const NOTIFICATION_TITLES: Readonly<Record<NotificationKind, string>> = {
  [NotificationKind.ApprovalNeeded]: "Approval needed",
  [NotificationKind.QuestionWaiting]: "A question is waiting",
  [NotificationKind.TurnFinished]: "Turn finished",
  [NotificationKind.TurnFailed]: "Turn failed",
  [NotificationKind.SelfEditApproval]: "Self-edit approval needed",
  [NotificationKind.EventsLost]: "Events were lost",
  [NotificationKind.IssueAssigned]: "Issue assigned to you",
  [NotificationKind.IssueCommented]: "New comment on an issue",
};

/** The request metadata a sub-agent's session sets: its lead's session, so a notification can say where to route it. */
export const ORIGIN_SESSION_METADATA = "origin_session_id";

const FAILED_STATES: readonly string[] = [AiTurnOutcome.Failed, AiTurnOutcome.Exhausted, AiTurnOutcome.Canceled];

/**
 * `notification`, derived from the loop events the bridge sees: a call or a question that waits for a person, and the end of
 * the turn. One per turn: it remembers the lead's session from `request.received` (a sub-agent's turn names it), and carries
 * no content and no tool input, only the kind, a fixed title and ids.
 */
export class NotificationProjection {
  private origin: string | null = null;

  /** The notification fields of `event`, or `null` when it is not one that notifies. */
  read(event: AiAgentEvent): HookFields | null {
    switch (event.kind) {
      case AiAgentEventKind.RequestReceived:
        this.origin = event.metadata[ORIGIN_SESSION_METADATA] ?? null;
        return null;
      case AiAgentEventKind.ToolApprovalRequested:
        return this.fields(NotificationKind.ApprovalNeeded, event.askId, event.call.toolUseId, event.call.name, null);
      case AiAgentEventKind.AskRequested:
        return this.fields(NotificationKind.QuestionWaiting, event.ask.id, event.call?.toolUseId ?? null, event.call?.name ?? null, null);
      case AiAgentEventKind.TurnEnded:
        if (event.state === AiTurnOutcome.Completed) {
          return this.fields(NotificationKind.TurnFinished, null, null, null, event.state);
        }
        return FAILED_STATES.includes(event.state) ? this.fields(NotificationKind.TurnFailed, null, null, null, event.state) : null;
      default:
        return null;
    }
  }

  private fields(kind: NotificationKind, ref: string | null, toolUseId: string | null, toolName: string | null, state: string | null): HookFields {
    return { kind, title: NOTIFICATION_TITLES[kind], ref, tool_use_id: toolUseId, tool_name: toolName, state, origin_session_id: this.origin };
  }
}

/** A sink of the turn's loop events that fires `notification` through `hooks`. */
export function notificationSink(hooks: TurnHooks): (event: AiAgentEvent) => void {
  const projection = new NotificationProjection();
  return (event) => {
    const fields = projection.read(event);
    if (fields !== null) {
      hooks.emit(HookEvent.Notification, fields, { at: event.at, seq: event.seq });
    }
  };
}
