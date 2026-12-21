import { AiTurnOutcome, AiTurnOutcomeSchema } from "../records/Outcome";
import { onKind, onKinds } from "./Emitter";
import type { AiEventSink } from "./Emitter";
import { AiAgentCommandName, AiAgentEventKind, AiAgentEventKindSchema, TOOL_KINDS, aiEventToolNames } from "./Kinds";
import type { AiAgentEvent } from "./Kinds";

export abstract class AiSubscriptions<R> {
  protected abstract add(handler: AiEventSink, sink: AiEventSink): R;

  onEvent(handler: AiEventSink): R {
    return this.add(handler, handler);
  }

  on(kind: AiAgentEventKind | string, handler: AiEventSink, nodes?: Iterable<string> | null): R {
    return this.add(handler, onKind(AiAgentEventKindSchema.parse(kind), handler, nodes));
  }

  onNodeEnter(handler: AiEventSink, nodes?: Iterable<string> | null): R {
    return this.on(AiAgentEventKind.GraphEntered, handler, nodes);
  }

  onNodeExit(handler: AiEventSink, nodes?: Iterable<string> | null): R {
    return this.on(AiAgentEventKind.GraphExited, handler, nodes);
  }

  onRequestReceived(handler: AiEventSink): R {
    return this.on(AiAgentEventKind.RequestReceived, handler);
  }

  onRequestRefused(handler: AiEventSink): R {
    return this.on(AiAgentEventKind.RequestRefused, handler);
  }

  onTurnStart(handler: AiEventSink): R {
    return this.on(AiAgentEventKind.TurnStarted, handler);
  }

  onTurnEnd(handler: AiEventSink, states?: Iterable<AiTurnOutcome | string> | null): R {
    const wanted = states === undefined || states === null ? null : new Set(Array.from(states, (s) => AiTurnOutcomeSchema.parse(s)));
    const where = wanted === null ? null : (event: AiAgentEvent): boolean => event.kind === AiAgentEventKind.TurnEnded && wanted.has(event.state);
    return this.add(handler, onKinds([AiAgentEventKind.TurnEnded], handler, where));
  }

  onTurnSuspended(handler: AiEventSink): R {
    return this.on(AiAgentEventKind.TurnSuspended, handler);
  }

  onTurnResumed(handler: AiEventSink): R {
    return this.on(AiAgentEventKind.TurnResumed, handler);
  }

  onCompleted(handler: AiEventSink): R {
    return this.onTurnEnd(handler, [AiTurnOutcome.Completed]);
  }

  onCanceled(handler: AiEventSink): R {
    return this.onTurnEnd(handler, [AiTurnOutcome.Canceled]);
  }

  onExhausted(handler: AiEventSink): R {
    return this.onTurnEnd(handler, [AiTurnOutcome.Exhausted]);
  }

  onFailed(handler: AiEventSink): R {
    return this.onTurnEnd(handler, [AiTurnOutcome.Failed]);
  }

  onMessageAppended(handler: AiEventSink): R {
    return this.on(AiAgentEventKind.MessageAppended, handler);
  }

  onModelFailed(handler: AiEventSink): R {
    return this.on(AiAgentEventKind.ModelFailed, handler);
  }


  onContextBuilding(handler: AiEventSink): R {
    return this.on(AiAgentEventKind.ContextBuilding, handler);
  }

  onContextBuilt(handler: AiEventSink): R {
    return this.on(AiAgentEventKind.ContextBuilt, handler);
  }

  onSkillToolsChecked(handler: AiEventSink): R {
    return this.on(AiAgentEventKind.SkillToolsChecked, handler);
  }

  onCompactionStarted(handler: AiEventSink): R {
    return this.on(AiAgentEventKind.CompactionStarted, handler);
  }

  onModelRequested(handler: AiEventSink): R {
    return this.on(AiAgentEventKind.ModelRequested, handler);
  }

  onModelDelta(handler: AiEventSink): R {
    return this.on(AiAgentEventKind.ModelDelta, handler);
  }

  onModelRetrying(handler: AiEventSink): R {
    return this.on(AiAgentEventKind.ModelRetrying, handler);
  }

  onModelGenerated(handler: AiEventSink): R {
    return this.on(AiAgentEventKind.ModelGenerated, handler);
  }


  onGraphRouted(handler: AiEventSink): R {
    return this.on(AiAgentEventKind.GraphRouted, handler);
  }

  onBudgetChecked(handler: AiEventSink): R {
    return this.on(AiAgentEventKind.GraphBudgetChecked, handler);
  }


  onOperationCompleted(handler: AiEventSink): R {
    return this.on(AiAgentEventKind.OperationCompleted, handler);
  }

  onOperationFailed(handler: AiEventSink): R {
    return this.on(AiAgentEventKind.OperationFailed, handler);
  }

  onOperationSkipped(handler: AiEventSink): R {
    return this.on(AiAgentEventKind.OperationSkipped, handler);
  }


  onCancelAccepted(handler: AiEventSink): R {
    return this.onCancel(AiAgentEventKind.ControlAccepted, handler);
  }

  onCancelApplied(handler: AiEventSink): R {
    return this.onCancel(AiAgentEventKind.ControlApplied, handler);
  }

  onCancelRejected(handler: AiEventSink): R {
    return this.onCancel(AiAgentEventKind.ControlRejected, handler);
  }

  onSteered(handler: AiEventSink): R {
    const steers: ReadonlySet<string> = new Set([AiAgentCommandName.Inject, AiAgentCommandName.Redirect]);
    return this.add(
      handler,
      onKinds([AiAgentEventKind.ControlApplied], handler, (event) => "command" in event && steers.has(event.command)),
    );
  }

  private onCancel(kind: string, handler: AiEventSink): R {
    return this.add(
      handler,
      onKinds([kind], handler, (event) => "command" in event && event.command === AiAgentCommandName.Cancel),
    );
  }


  onAskRequested(handler: AiEventSink, tools?: Iterable<string> | null): R {
    return this.onTools([AiAgentEventKind.AskRequested], handler, tools);
  }

  onAskAnswered(handler: AiEventSink, tools?: Iterable<string> | null): R {
    return this.onTools([AiAgentEventKind.AskAnswered], handler, tools);
  }

  onAskDeclined(handler: AiEventSink, tools?: Iterable<string> | null): R {
    return this.onTools([AiAgentEventKind.AskDeclined], handler, tools);
  }

  onAskExpired(handler: AiEventSink, tools?: Iterable<string> | null): R {
    return this.onTools([AiAgentEventKind.AskExpired], handler, tools);
  }


  onPermissionRequested(handler: AiEventSink, tools?: Iterable<string> | null): R {
    return this.onTools([AiAgentEventKind.PermissionRequested], handler, tools);
  }

  onPermissionApproved(handler: AiEventSink, tools?: Iterable<string> | null): R {
    return this.onTools([AiAgentEventKind.PermissionApproved], handler, tools);
  }

  onPermissionDenied(handler: AiEventSink, tools?: Iterable<string> | null): R {
    return this.onTools([AiAgentEventKind.PermissionDenied], handler, tools);
  }


  onToolCallsRequested(handler: AiEventSink, tools?: Iterable<string> | null): R {
    return this.onTools([AiAgentEventKind.ToolCallsRequested], handler, tools);
  }

  onToolApprovalRequested(handler: AiEventSink, tools?: Iterable<string> | null): R {
    return this.onTools([AiAgentEventKind.ToolApprovalRequested], handler, tools);
  }

  onToolApprovalAccepted(handler: AiEventSink, tools?: Iterable<string> | null): R {
    return this.onTools([AiAgentEventKind.ToolApprovalAccepted], handler, tools);
  }

  onToolApprovalDenied(handler: AiEventSink, tools?: Iterable<string> | null): R {
    return this.onTools([AiAgentEventKind.ToolApprovalDenied], handler, tools);
  }

  onToolRepairRequested(handler: AiEventSink, tools?: Iterable<string> | null): R {
    return this.onTools([AiAgentEventKind.ToolRepairRequested], handler, tools);
  }

  onToolRepaired(handler: AiEventSink, tools?: Iterable<string> | null): R {
    return this.onTools([AiAgentEventKind.ToolRepaired], handler, tools);
  }

  onToolStarted(handler: AiEventSink, tools?: Iterable<string> | null): R {
    return this.onTools([AiAgentEventKind.ToolStarted], handler, tools);
  }

  onToolResult(handler: AiEventSink, tools?: Iterable<string> | null): R {
    return this.onTools([AiAgentEventKind.ToolResult], handler, tools);
  }

  onToolEvent(handler: AiEventSink, tools?: Iterable<string> | null): R {
    return this.onTools(TOOL_KINDS, handler, tools);
  }

  private onTools(kinds: Iterable<AiAgentEventKind | string>, handler: AiEventSink, tools?: Iterable<string> | null): R {
    const names = tools === undefined || tools === null ? null : new Set(tools);
    const where =
      names === null
        ? null
        : (event: AiAgentEvent): boolean => [...aiEventToolNames(event)].some((name) => names.has(name));
    return this.add(handler, onKinds(kinds, handler, where));
  }
}
