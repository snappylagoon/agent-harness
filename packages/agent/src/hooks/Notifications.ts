import { AiAgentEventKind } from "../events/Kinds";
import type { AiAgentEvent } from "../events/Kinds";
import { AiTurnOutcome } from "../records/Outcome";
import type { HookFields } from "./Descriptor";
import { HookEvent } from "./Names";
import type { TurnHooks } from "./TurnHooks";
import { NotificationKind } from "@agent-harness/protocol/NotificationKinds";
export { NotificationKind } from "@agent-harness/protocol/NotificationKinds";

export const NOTIFICATION_TITLES: Readonly<Record<NotificationKind, string>> = {
  [NotificationKind.ApprovalNeeded]: "Approval needed",
  [NotificationKind.QuestionWaiting]: "A question is waiting",
  [NotificationKind.TurnFinished]: "Turn finished",
  [NotificationKind.TurnFailed]: "Turn failed",
  [NotificationKind.SessionStarted]: "Session started",
  [NotificationKind.SessionClosed]: "Session closed",
  [NotificationKind.SubagentStarted]: "Sub-agent started",
  [NotificationKind.SubagentQuestion]: "Question from a sub-agent",
  [NotificationKind.SubagentFinished]: "Sub-agent finished",
  [NotificationKind.SelfEditApproval]: "Self-edit approval needed",
  [NotificationKind.EventsLost]: "Events were lost",
  [NotificationKind.IssueAssigned]: "Issue assigned to you",
  [NotificationKind.IssueCommented]: "New comment on an issue",
};

export const ORIGIN_SESSION_METADATA = "origin_session_id";

const FAILED_STATES: readonly string[] = [AiTurnOutcome.Failed, AiTurnOutcome.Exhausted, AiTurnOutcome.Canceled];

export class NotificationProjection {
  private origin: string | null = null;
  private readonly deferTurnEnd: boolean;

  constructor(options: { readonly deferTurnEnd?: boolean } = {}) {
    this.deferTurnEnd = options.deferTurnEnd === true;
  }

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
        if (this.deferTurnEnd) {
          return null;
        }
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

export function notificationSink(hooks: TurnHooks): (event: AiAgentEvent) => void {
  const projection = new NotificationProjection({ deferTurnEnd: hooks.deferTurnEndNotification });
  return (event) => {
    const fields = projection.read(event);
    if (fields !== null) {
      hooks.emit(HookEvent.Notification, fields, { at: event.at, seq: event.seq });
    }
  };
}
