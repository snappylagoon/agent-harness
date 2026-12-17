import { AiTurnOutcome, AiTurnOutcomeSchema } from "../records/Outcome";
import { onKind, onKinds } from "./Emitter";
import type { AiEventSink } from "./Emitter";
import { AiAgentCommandName, AiAgentEventKind, AiAgentEventKindSchema, TOOL_KINDS, aiEventToolNames } from "./Kinds";
import type { AiAgentEvent } from "./Kinds";

/**
 * The ways to listen, shared by `AiAgent` (every run, from the next on) and `AiAgentRun` (this run).
 *
 * `onEvent` hears everything. `on(kind, handler)` hears one kind, and the named ones below are `on` with the kind filled
 * in, so a handler never begins with `if (event.kind !== ...)`. The two classes differ only in what registering returns
 * and where the sink goes, which is `add`.
 *
 * A handler may be sync or async. One that throws is logged and skipped, and never fails the run: an event a handler must
 * not miss goes to the agent's `commit` sink instead.
 */
export abstract class AiSubscriptions<R> {
  /** Register `sink`, which is `handler` or a filter around it; answer what the caller gets back. */
  protected abstract add(handler: AiEventSink, sink: AiEventSink): R;

  /** Every event, in `seq` order. */
  onEvent(handler: AiEventSink): R {
    return this.add(handler, handler);
  }

  /**
   * The events of one `kind`, and with `nodes`, only those of the nodes named. A kind that does not exist is refused now,
   * not left to never fire.
   */
  on(kind: AiAgentEventKind | string, handler: AiEventSink, nodes?: Iterable<string> | null): R {
    return this.add(handler, onKind(AiAgentEventKindSchema.parse(kind), handler, nodes));
  }

  /** `graph.entered`: every node, or only `nodes`. */
  onNodeEnter(handler: AiEventSink, nodes?: Iterable<string> | null): R {
    return this.on(AiAgentEventKind.GraphEntered, handler, nodes);
  }

  /** `graph.exited`: the outcome and how long the node took, for every node or only `nodes`. */
  onNodeExit(handler: AiEventSink, nodes?: Iterable<string> | null): R {
    return this.on(AiAgentEventKind.GraphExited, handler, nodes);
  }

  /** `request.received`: a request was accepted and a turn will begin: the model, budget and enabled tools. */
  onRequestReceived(handler: AiEventSink): R {
    return this.on(AiAgentEventKind.RequestReceived, handler);
  }

  /** `request.refused`: a request that never became a turn, and why. */
  onRequestRefused(handler: AiEventSink): R {
    return this.on(AiAgentEventKind.RequestRefused, handler);
  }

  /** `turn.started`. */
  onTurnStart(handler: AiEventSink): R {
    return this.on(AiAgentEventKind.TurnStarted, handler);
  }

  /** `turn.ended`, for every outcome or only `states`: `onTurnEnd(alert, ["failed"])`. */
  onTurnEnd(handler: AiEventSink, states?: Iterable<AiTurnOutcome | string> | null): R {
    const wanted = states === undefined || states === null ? null : new Set(Array.from(states, (s) => AiTurnOutcomeSchema.parse(s)));
    const where = wanted === null ? null : (event: AiAgentEvent): boolean => event.kind === AiAgentEventKind.TurnEnded && wanted.has(event.state);
    return this.add(handler, onKinds([AiAgentEventKind.TurnEnded], handler, where));
  }

  /** `turn.suspended`: the turn waits for a person; `waiting` says on what and `deadline` until when. */
  onTurnSuspended(handler: AiEventSink): R {
    return this.on(AiAgentEventKind.TurnSuspended, handler);
  }

  /** `turn.resumed`: a suspended turn went on; `waitedMs` is the time it was suspended. */
  onTurnResumed(handler: AiEventSink): R {
    return this.on(AiAgentEventKind.TurnResumed, handler);
  }

  /** `turn.ended` when the turn `completed`: it has an answer. */
  onCompleted(handler: AiEventSink): R {
    return this.onTurnEnd(handler, [AiTurnOutcome.Completed]);
  }

  /** `turn.ended` when the turn ended `canceled`: its `reason` is what `cancel()` was given. */
  onCanceled(handler: AiEventSink): R {
    return this.onTurnEnd(handler, [AiTurnOutcome.Canceled]);
  }

  /** `turn.ended` when the budget ran out: `exhaustedBy` names the dimension. */
  onExhausted(handler: AiEventSink): R {
    return this.onTurnEnd(handler, [AiTurnOutcome.Exhausted]);
  }

  /**
   * `turn.ended` when the turn `failed`: `error` is why, or `reason` for a turn aborted by a throw (`AiGraphError`,
   * `AiCommitError`). A request refused before a turn began is `onRequestRefused`.
   */
  onFailed(handler: AiEventSink): R {
    return this.onTurnEnd(handler, [AiTurnOutcome.Failed]);
  }

  /** `message.appended`: every message the transcript gains, with who produced it. */
  onMessageAppended(handler: AiEventSink): R {
    return this.on(AiAgentEventKind.MessageAppended, handler);
  }

  /** `model.failed`: the model call's final error. */
  onModelFailed(handler: AiEventSink): R {
    return this.on(AiAgentEventKind.ModelFailed, handler);
  }

  // ── the model call ──────────────────────────────────────────────────────────────

  /** `context.building`: a pass is about to build what it sends the model. */
  onContextBuilding(handler: AiEventSink): R {
    return this.on(AiAgentEventKind.ContextBuilding, handler);
  }

  /** `context.built`: what a pass sends (message count, tool names) and which enabled tools are `unavailable`. */
  onContextBuilt(handler: AiEventSink): R {
    return this.on(AiAgentEventKind.ContextBuilt, handler);
  }

  /** `skill.tools_checked`: the tools a skill's `allowed-tools` named: those loaded for the turn, and those that could not be. */
  onSkillToolsChecked(handler: AiEventSink): R {
    return this.on(AiAgentEventKind.SkillToolsChecked, handler);
  }

  /** `model.requested`: the call went out, with its address, provider and the full context. */
  onModelRequested(handler: AiEventSink): R {
    return this.on(AiAgentEventKind.ModelRequested, handler);
  }

  /** `model.delta`: a piece of a streamed answer, for showing it as it arrives. */
  onModelDelta(handler: AiEventSink): R {
    return this.on(AiAgentEventKind.ModelDelta, handler);
  }

  /** `model.retrying`: an attempt failed and the binding will wait `delayS` and try again. */
  onModelRetrying(handler: AiEventSink): R {
    return this.on(AiAgentEventKind.ModelRetrying, handler);
  }

  /** `model.generated`: the model answered, with its usage. */
  onModelGenerated(handler: AiEventSink): R {
    return this.on(AiAgentEventKind.ModelGenerated, handler);
  }

  // ── the loop ────────────────────────────────────────────────────────────────────

  /** `graph.routed`: after a node, where the graph went and why: the edge, its label and its condition. */
  onGraphRouted(handler: AiEventSink): R {
    return this.on(AiAgentEventKind.GraphRouted, handler);
  }

  /** `graph.budget_checked`: before a model call, what is left of the steps, tokens and seconds, and what ran out. */
  onBudgetChecked(handler: AiEventSink): R {
    return this.on(AiAgentEventKind.GraphBudgetChecked, handler);
  }

  // ── operations: one event per run, carrying the run and its attempts ──

  /** `operation.completed`: a run of an operation made its result. */
  onOperationCompleted(handler: AiEventSink): R {
    return this.on(AiAgentEventKind.OperationCompleted, handler);
  }

  /** `operation.failed`: a run failed or went to a person. The turn goes on unless the operation is required. */
  onOperationFailed(handler: AiEventSink): R {
    return this.on(AiAgentEventKind.OperationFailed, handler);
  }

  /** `operation.skipped`: a run did not call a model; its `skipReason` says why. */
  onOperationSkipped(handler: AiEventSink): R {
    return this.on(AiAgentEventKind.OperationSkipped, handler);
  }

  // ── cancel: the one command wired, so one hook each (`control.*` carries a `command`) ──

  /** `control.accepted` for a cancel: a gate saw it. */
  onCancelAccepted(handler: AiEventSink): R {
    return this.onCancel(AiAgentEventKind.ControlAccepted, handler);
  }

  /** `control.applied` for a cancel: the turn stopped, at a gate. */
  onCancelApplied(handler: AiEventSink): R {
    return this.onCancel(AiAgentEventKind.ControlApplied, handler);
  }

  /** `control.rejected` for a cancel: asked twice, or the turn ended another way first; `reason` says. */
  onCancelRejected(handler: AiEventSink): R {
    return this.onCancel(AiAgentEventKind.ControlRejected, handler);
  }

  /**
   * `control.applied` for a steer (`inject`, `redirect`): the message is in the transcript; `by` says who changed the turn.
   */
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

  // ── asking a person: one hook per thing that happens to an ask ──

  /** `ask.requested`: a person is being asked questions, with the ask and when the wait ends. */
  onAskRequested(handler: AiEventSink, tools?: Iterable<string> | null): R {
    return this.onTools([AiAgentEventKind.AskRequested], handler, tools);
  }

  /** `ask.answered`: the person answered, and the answer fits the ask. */
  onAskAnswered(handler: AiEventSink, tools?: Iterable<string> | null): R {
    return this.onTools([AiAgentEventKind.AskAnswered], handler, tools);
  }

  /** `ask.declined`: the person chose not to answer; the model is told. */
  onAskDeclined(handler: AiEventSink, tools?: Iterable<string> | null): R {
    return this.onTools([AiAgentEventKind.AskDeclined], handler, tools);
  }

  /** `ask.expired`: nobody answered in time; the model is told no answer came. */
  onAskExpired(handler: AiEventSink, tools?: Iterable<string> | null): R {
    return this.onTools([AiAgentEventKind.AskExpired], handler, tools);
  }

  // ── permissions: one hook per thing that happens to a permission ──

  /** `permission.requested`: a person is asked whether the agent may do something beyond one call. */
  onPermissionRequested(handler: AiEventSink, tools?: Iterable<string> | null): R {
    return this.onTools([AiAgentEventKind.PermissionRequested], handler, tools);
  }

  /** `permission.approved`: a person allowed it, and for how long. */
  onPermissionApproved(handler: AiEventSink, tools?: Iterable<string> | null): R {
    return this.onTools([AiAgentEventKind.PermissionApproved], handler, tools);
  }

  /** `permission.denied`: a person (or a timeout) said no. */
  onPermissionDenied(handler: AiEventSink, tools?: Iterable<string> | null): R {
    return this.onTools([AiAgentEventKind.PermissionDenied], handler, tools);
  }

  // ── tools: one hook per thing that happens to a call; `tools` keeps only those tools' events ──

  /** `tool.calls_requested`: the model asked for a batch. With `tools`, only batches that include one of them. */
  onToolCallsRequested(handler: AiEventSink, tools?: Iterable<string> | null): R {
    return this.onTools([AiAgentEventKind.ToolCallsRequested], handler, tools);
  }

  /** `tool.approval_requested`: a call started waiting for a person, with its input, access and deadline. */
  onToolApprovalRequested(handler: AiEventSink, tools?: Iterable<string> | null): R {
    return this.onTools([AiAgentEventKind.ToolApprovalRequested], handler, tools);
  }

  /** `tool.approval_accepted`: a person approved the call; `decidedBy` is who. */
  onToolApprovalAccepted(handler: AiEventSink, tools?: Iterable<string> | null): R {
    return this.onTools([AiAgentEventKind.ToolApprovalAccepted], handler, tools);
  }

  /**
   * `tool.approval_denied`: the call will not run and the turn stops. `decidedBy` is who declined, `timeout`, or
   * `approver` when the hold failed.
   */
  onToolApprovalDenied(handler: AiEventSink, tools?: Iterable<string> | null): R {
    return this.onTools([AiAgentEventKind.ToolApprovalDenied], handler, tools);
  }

  /** `tool.repair_requested`: a call failed with an input that does not fit, and the model was asked for a new one. */
  onToolRepairRequested(handler: AiEventSink, tools?: Iterable<string> | null): R {
    return this.onTools([AiAgentEventKind.ToolRepairRequested], handler, tools);
  }

  /** `tool.repaired`: a corrected call worked, and the failed attempt left what the model sees. */
  onToolRepaired(handler: AiEventSink, tools?: Iterable<string> | null): R {
    return this.onTools([AiAgentEventKind.ToolRepaired], handler, tools);
  }

  /** `tool.started`: the call has its slot and is running. */
  onToolStarted(handler: AiEventSink, tools?: Iterable<string> | null): R {
    return this.onTools([AiAgentEventKind.ToolStarted], handler, tools);
  }

  /** `tool.result`: a call's end, whatever it was: `call.state` says succeeded, failed, denied or canceled. */
  onToolResult(handler: AiEventSink, tools?: Iterable<string> | null): R {
    return this.onTools([AiAgentEventKind.ToolResult], handler, tools);
  }

  /** Every tool event (`TOOL_KINDS`), for a call's whole life, in order. */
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
