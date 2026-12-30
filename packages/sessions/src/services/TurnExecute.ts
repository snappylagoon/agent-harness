import { recordSessionTraceStore } from "./SessionTraceCleanup";

import { messageInputTokens } from "@agent-harness/core/PromptTokens";
import { resultBudget } from "./ResultBudget";
import { AiAgentEventKind, AiMessageSource, type AiAgent, type AiAgentConfig, aiMessageWithTurnNote, operationSettings, type AiAgentResponse, type AiAgentRun } from "@agent-harness/agent";
import type { AiAgentContext } from "@agent-harness/agent/Authoring";
import { availableCheckpoints } from "../CheckpointHydrate";
import { sessionCompactionHost } from "../CompactionHost";
import { AiMessageAppendedEventSchema, type AiAgentEvent } from "@agent-harness/agent/Authoring";
import type { IAgentAssignmentRunner } from "@agent-harness/agent";
import type { AiRecall } from "@agent-harness/agent/Authoring";
import { budgeted } from "@agent-harness/agent/Authoring";
import type { AiApprover } from "@agent-harness/agent/Authoring";
import { aiPermissionSettingsNarrowed, type AiPermissionSettings } from "@agent-harness/agent";
import { type AiCaller, AiRole, aiMessageFromText, MEMORY_TIMING, OPERATIONS, TurnTrigger, clockTimeZone, isAiCallError, type AiMessage } from "@agent-harness/core";
import { aiMessageWithCaller, aiMessageWithId, aiMessageExtensions } from "@agent-harness/core/Authoring";
import { AiHarnessRunExtension } from "@agent-harness/agent/Authoring";
import { HostLogKind, HostLogLevel, hostLog } from "@agent-harness/core/HostLog";
import { jsonCopy } from "@agent-harness/core/Authoring";
import { SessionApprover } from "../Answers";
import { isBuiltAgent } from "../Agents";
import type { BuiltAgent } from "../Agents";
import { holdTurnUnit } from "../TurnUnits";
import { needsAutomaticTitle, recordTitleFromInput, runAfterTurn } from "./SessionSideCalls";
import { afterTurnPolicyOf, hasAfterTurnWork, startFactsAfterTurn } from "./SessionFactsJob";
import { startTitleAlongsideTurn } from "./SessionTitleJob";
import { fittedTurns } from "../Context";
import { SessionRefused } from "../Errors";
import { graphKind } from "../graphs/Kinds";
import { hydrateTurns } from "../Hydrate";
import { SessionHookEvents } from "../Hooks";
import { switchingModel, turnSwitchReason } from "../ModelSwitch";
import { SessionJournal, journalPolicyOf } from "../Journal";
import type { JournalPolicy } from "../Journal";
import { turnServices } from "../TurnServices";
import { TurnSpend } from "../TurnSpend";
import { EmbeddingPurpose } from "@agent-harness/core";
import { SkillLoadedEventSchema, TurnSeparatorEventSchema } from "../Events";
import { recallCandidates, recallPolicy } from "../Recall";
import type { Session, SessionTimeline, SessionTurn, SessionTurnTrace } from "../records";
import { SessionTurnState, TRUSTED_METADATA, newSessionTurnTrace, sessionTurnResuming } from "../records";
import { SubAgentExecutionMetadata } from "@agent-harness/protocol";
import { type TurnSeparator, type WorkspaceFolderFact, branchedFromOf, factsOfLast, reasoningOf, separatorsFor, workspaceOfTurn } from "../Separators";
import { withoutMemory } from "../SettingsLadder";
import { trustedWakeOf, withTrustedWake } from "./TrustedWake";
import type { TrustedWake } from "./TrustedWake";
import { latestSpec, withReading } from "../Spec";
import { FORMAT as TRACE_FORMAT, type TraceWriter, tracePrefix, traceSettings, traceWriterFor } from "../Trace";
import { TurnEvents, beforeTheLoop, prepared } from "../TurnEvents";
import { offeringPricesOf } from "../Usage";
import type { ISessionRun } from "./Run";
import { sessionFileResolver } from "./SessionFileResolver";
import { SessionJobHost } from "./SessionJobs";
import { type SessionEnv, sessionEmbeddingOf } from "./Support";
import { StoppedIterating, endEdges, failed } from "./TurnAbandon";
import { isAgentResponse, memoryAccess, resumption } from "./TurnAgent";
import { afterTurnClosedCheckpoint } from "./SessionCheckpoints";
import { closeOnceMore, endFeed, finishTrace, suspend } from "./TurnClose";

import { newTurnRequest, turnMemoryTags, turnRequestOf } from "./TurnRequest";
import { extractionLabelsOf } from "./SessionMemoryLabels";
import { type SkillLoad, createTurn, loadRunSettings, turnSettings, withFactLabels } from "./TurnStart";
import { SUBAGENT_SESSION_TYPE, SUBAGENT_TIME_LIMIT_REACHED_LABEL } from "./SessionSubAgents";
import { INLINE, type TurnResult } from "./TurnTypes";
import type { TurnWorkflow } from "./TurnWorkflow";

async function probeFolders(env: SessionEnv, sessionId: string): Promise<readonly WorkspaceFolderFact[] | null> {
  try {
    return env.workspaceProbe === undefined || env.workspaceProbe === null ? null : await env.workspaceProbe.folders(sessionId, env.uow);
  } catch (error) {
    hostLog(HostLogLevel.Warn, HostLogKind.WorkspaceProbe, { sessionId, error: error instanceof Error ? error.message : String(error) });
    return null;
  }
}

function resumeOption(metadata: Readonly<Record<string, string>>): { readonly resume?: { readonly harness: string; readonly sessionId: string } } {
  const sessionId = metadata[TRUSTED_METADATA.ResumeSessionId];
  const harness = metadata[TRUSTED_METADATA.ResumeHarness];
  return sessionId && harness ? { resume: { harness, sessionId } } : {};
}

/** Persist the exact native session reported by this turn and advance only this timeline's coverage marker. */
async function saveHarnessSession(
  env: SessionEnv,
  session: Session,
  timeline: SessionTimeline,
  closed: SessionTurn,
  response: AiAgentResponse,
  built: BuiltAgent | null,
): Promise<void> {
  const harnessId = closed.harness;
  const context = response.context;
  if (harnessId === null) return;
  const reported = context === null
    ? null
    : context.messages.flatMap((message) => aiMessageExtensions(message, AiHarnessRunExtension)).findLast((run) => run.harness === harnessId && run.sessionId !== null) ?? null;
  const nativeSessionId = reported?.sessionId ?? closed.runtimeSessionId;
  if (nativeSessionId === null || nativeSessionId === "") return;
  const cwd = built?.harnessCwd ?? (typeof closed.snapshot["harness_cwd"] === "string" ? closed.snapshot["harness_cwd"] as string : process.cwd());
  const key = { tenant: session.tenant, sessionId: session.id, timelineId: timeline.id, harnessId };
  const latest = context?.messages.findLast((message) => message.id !== null && (message.role === AiRole.USER || message.role === AiRole.ASSISTANT));
  const request = context?.turn.messages.findLast((message) => message.id !== null && message.role === AiRole.USER);
  const coveredThroughMessageId = closed.state === SessionTurnState.FinalAnswer || closed.state === SessionTurnState.Exhausted
    ? latest?.id ?? null
    : request?.id ?? null;
  try {
    const saved = await env.uow.harnessSessions.upsert(key, { nativeSessionId, cwd });
    if (coveredThroughMessageId !== null) {
      await env.uow.harnessSessions.updateCoverage(key, {
        nativeSessionId: saved.nativeSessionId,
        cwd: saved.cwd,
        coveredThroughMessageId: saved.coveredThroughMessageId,
      }, coveredThroughMessageId);
    }
    await env.uow.commit();
  } catch (error) {
    await env.uow.rollback().catch(() => undefined);
    hostLog(HostLogLevel.Warn, HostLogKind.Notice, {
      sessionId: session.id, turnId: closed.id, harness: harnessId,
      error: error instanceof Error ? error.message : String(error),
    });
  }
}

function wakeOption(metadata: Readonly<Record<string, string>>): { readonly wake?: TrustedWake } {
  const wake = trustedWakeOf(metadata);
  return wake === null ? {} : { wake };
}

export type AssignmentRunnerFactory = (
  env: SessionEnv,
  sessionId: string,
  turnId: string,
  explicit: AiApprover | null,
  permissions: AiPermissionSettings,
) => IAgentAssignmentRunner;

export async function* runTurn(
  env: SessionEnv,
  session: Session,
  timeline: SessionTimeline,
  message: string | AiMessage,
  options: {
    readonly caller: AiCaller;
    readonly run: ISessionRun;
    readonly delegates: AssignmentRunnerFactory;
    readonly settings?: AiAgentConfig | null;
    readonly instructions?: string | null;
    readonly stream?: boolean;
    readonly metadata?: Readonly<Record<string, string>> | null;
    readonly activate?: boolean;
  },
): AsyncGenerator<unknown, void, undefined> {
  const request = newTurnRequest({
    caller: options.caller,
    message,
    settings: options.settings ?? null,
    instructions: options.instructions ?? null,
    stream: options.stream ?? true,
    metadata: { ...(options.metadata ?? {}) },
  });
  const turn = await createTurn(env, session, timeline, request, {
    claimFor: INLINE,
    activate: options.activate ?? false,
  });
  await env.uow.commit();
  for await (const item of executeClaimed(env, session, timeline, turn, { run: options.run, delegates: options.delegates })) {
    yield item;
  }
}

export async function* executeClaimed(
  env: SessionEnv,
  session: Session,
  timeline: SessionTimeline,
  turn: SessionTurn,
  options: { readonly run: ISessionRun; readonly delegates: AssignmentRunnerFactory },
): AsyncGenerator<unknown, void, undefined> {
  const run = options.run;
  const uow = env.uow;
  let request = turnRequestOf(turn.request);
  const firstOfSession = turn.depth === 1 && timeline.parentTimelineId === null;
  const resumed = sessionTurnResuming(turn);
  let attempt = resumed ? 2 : 1;
  let span: SessionTurnTrace | null = null;
  const trace = env.trace;
  if (trace !== null) {
    attempt = (await uow.traces.ofTurn(turn.id)).length + 1;
    span = newSessionTurnTrace({
      sessionId: session.id,
      turnId: turn.id,
      attempt,
      blobRef: tracePrefix(session.id, turn.id, attempt),
      format: TRACE_FORMAT,
      startedAt: turn.startedAt ?? env.clock.now(),
    });
    await recordSessionTraceStore(env, session.id, trace);
    await uow.traces.add(span);
  }
  await uow.turns.save(turn);
  await uow.commit();

  const sessionId = session.id;
  const turnId = turn.id;
  const holder = turn.claimedBy;
  let response: AiAgentResponse | null = null;
  let journal: SessionJournal | null = null;
  let journalPolicy: JournalPolicy | null = null;
  let services: ReturnType<typeof turnServices> | null = null;
  let releaseUnit: (() => void) | null = null;
  const tracer: TraceWriter | null =
    trace !== null && traceSettings(trace).write && span !== null ? traceWriterFor(trace, span.blobRef) : null;
  const spanId = span !== null ? span.id : null;
  const publish = env.feed !== null ? env.feed.publisher(turnId) : null;
  const hookEvents = env.hooks !== null ? new SessionHookEvents() : null;
  const spend = new TurnSpend({ tenant: session.tenant, sessionId, turnId });
  const events = new TurnEvents(session, turn, {
    caller: request.caller,
    now: () => env.clock.now(),
    sinks: [tracer?.sink, publish, hookEvents?.sink].filter((sink) => sink !== null && sink !== undefined),
    tracer,
    seq: resumed ? Number(turn.suspension["seq"] ?? 0) : 0,
  });
  let handled = false;
  let loopEnded = false;
  let agent: AiAgent | null = null;
  let builtAgentValue: BuiltAgent | null = null;
  let workflow: TurnWorkflow | null = null;
  try {
    // The claim is committed. Let the workspace probe settle its reads before any
    // preparation writes that must be committed with the turn snapshot.
    const folders = workspaceOfTurn(turn) ?? (await probeFolders(env, sessionId));
    const requests =
      attempt === 1
        ? await uow.requests.appliedTo(session.id, turnId)
        : [];
    await beforeTheLoop(events, session, turn, {
      firstOfSession,
      requests,
      queuedAt: request.queuedAt,
      attempt,
      inline: turn.claimedBy === INLINE,
    });
    const ran = await loadRunSettings(env, session);
    let config = withTrustedWake(ran.config, request.metadata);
    let runtime = ran.runtime;
    const spec = request.agent ?? (await latestSpec(uow, session));
    if (spec !== null && !spec.remembers) {
      config = withoutMemory(config);
    }
    const turns = [...(await uow.turns.onTimeline(timeline.id, { throughDepth: turn.depth - 1 }))];
    const grouped = hydrateTurns(turns, await uow.messages.ofTurns(turns.map((earlier) => earlier.id)));
    const handed = fittedTurns(grouped, operationSettings(config.operations, OPERATIONS["compaction.context"].id).options);
    const history = handed.flatMap(([, group]) => [...group]);
    if (!resumed && env.turnWorkflow !== undefined) {
      workflow = await env.turnWorkflow({ env, session, turn, request, config });
      if (workflow !== null) {
        config = workflow.config ?? config;
        runtime = workflow.runtime ?? runtime;
        if (workflow.settings !== undefined) request = { ...request, settings: workflow.settings };
      }
    }
    const policy = journalPolicyOf(runtime !== null ? graphKind(runtime.graph) : null, config, timeline.id, env.projectTitleForSession?.(session), session.parentSessionId !== null /* child */);
    const title = policy.title && turn.trigger !== TurnTrigger.JobResult && await needsAutomaticTitle(env, session);
    if (!title) {
      config = { ...config, operations: { ...config.operations, title: { ...config.operations?.title, enabled: false } } };
    }
    journalPolicy = { ...policy, title, memoryTags: turnMemoryTags(request) };
    journal = new SessionJournal(uow, session, turn, journalPolicy, {
      edges: true,
      embeddingModel: sessionEmbeddingOf(env)?.model ?? null,
      screen: env.screen,
      offering: offeringPricesOf(env.client),
      hooks: env.hooks,
      signal: run.signal,
      now: () => env.clock.now(),
      onSeparator: async (separator) => {
        await events.emit(TurnSeparatorEventSchema, { separator });
      },
    });
    const sourceJournal = journal;
    const compaction = sessionCompactionHost({
      sessionId,
      turns: new Map(handed.flatMap(([earlier, group]) => group.flatMap((one) => (one.id === null ? [] : [[one.id, earlier.id] as const])))),
      memory: journalPolicy.memory,
      journal: async (work) => await work(sourceJournal),
    });
    // The agent still receives the recorded input, with any model-only workflow note.
    let recordedInput: AiMessage | null = null;
    const wasRecordedEarly = (event: AiAgentEvent): boolean =>
      recordedInput !== null && event.kind === AiAgentEventKind.MessageAppended
      && event.producedBy === AiMessageSource.Request && event.message.id === recordedInput.id;
    releaseUnit = holdTurnUnit(sessionId, uow);
    services = turnServices(env, sourceJournal, sessionId, turnId);
    if (env.agents === null) {
      throw new SessionRefused("no_agent_source", "this environment has no agent source: nothing can run a turn");
    }
    const binding = workflow?.binding === undefined ? ran.binding ?? null : workflow.binding;
    const previousTurn = turns.at(-1) ?? null;
    const previousTurnIsNativeTimeline = previousTurn !== null && previousTurn.originTimelineId === timeline.id;
    const built = await env.agents.agentFor(session, config, {
      runtime,
      timelineId: timeline.id,
      previousHarness: previousTurn?.harness ?? null,
      previousHarnessCwd: previousTurnIsNativeTimeline
        ? typeof previousTurn.snapshot["harness_cwd"] === "string" ? previousTurn.snapshot["harness_cwd"] as string : typeof previousTurn.snapshot["workspace_cwd"] === "string" ? previousTurn.snapshot["workspace_cwd"] as string : null
        : null,
      previousNativeSessionId: previousTurnIsNativeTimeline ? previousTurn.runtimeSessionId : null,
      hasPreviousTurn: turns.length > 0,
      binding,
      ...wakeOption(request.metadata),
      ...resumeOption(request.metadata),
      services: services.services,
      commit: withReading(async (event) => {
        if (!wasRecordedEarly(event)) await sourceJournal.commit(event);
      }, async (read) => await sourceJournal.reading(read)),
    });
    builtAgentValue = isBuiltAgent(built) ? built : null;
    const made: AiAgent = isBuiltAgent(built) ? built.agent : built;
    agent = made;
    if (env.files !== null) {
      made.resolveFilesWith(sessionFileResolver(env, session));
    }
    made.priceWith(journal);
    if (env.hooks !== null) {
      made.useHooks(env.hooks);
    }
    const extraTools = builtAgentValue?.extraTools ?? [];
    const turnConfig =
      extraTools.length > 0 && Array.isArray(config.agent?.tools?.enabled)
        ? {
            ...config,
            agent: {
              ...config.agent,
              tools: {
                ...config.agent.tools,
                enabled: [...new Set([...config.agent.tools.enabled, ...extraTools])],
              },
            },
          }
        : config;
    let effective = await turnSettings(env, session, turnConfig, request);
    if (!title) {
      effective = { ...effective, operations: { ...effective.operations, title: { ...effective.operations?.title, enabled: false } } };
    }
    if (session.sessionType === SUBAGENT_SESSION_TYPE) {
      const toolsDisabled = session.labels[SUBAGENT_TIME_LIMIT_REACHED_LABEL] === "true";
      effective = {
        ...effective,
        budget: {
          ...effective.budget,
          softSeconds: true,
          ...(toolsDisabled ? { toolsDisabled: true } : {}),
        },
        ...(toolsDisabled ? { tools: { ...effective.tools, enabled: [] } } : {}),
      };
    }
    if (journalPolicy.memory) {
      effective = withFactLabels(effective, await extractionLabelsOf(uow, session.tenant, policy.memoryLabelsMode));
    }
    const explicitApprover = made.approver;
    let approver: SessionApprover | null = null;
    const suspends = made.settings.wait?.suspend === true || effective.wait?.suspend === true;
    if (made.approver === null && !suspends) {
      const sessionApprover = new SessionApprover();
      approver = sessionApprover;
      made.approveWith(async (ask) => await sessionApprover.respond(ask));
    }
    let recall: AiRecall | null = null;
    const recalling = !resumed ? recallPolicy(config, runtime) : null;
    if (recalling !== null) {
      const tags = journalPolicy.memoryTags;
      recall = await spend.within(() => recallCandidates(env, session, recalling, request.message, {
        caller: request.caller,
        handed: new Set(handed.map(([earlier]) => earlier.id)),
        access: memoryAccess(built),
        boostTags: tags,
      }), EmbeddingPurpose.Recall);
      if (recall !== null && !made.harness.capabilities.graph) {
        const kept = budgeted(recall.candidates, recalling.maxItems, recalling.maxTokens);
        recall = { ...recall, candidates: kept };
      }
    }
    turn.agentRevision = builtAgentValue !== null ? builtAgentValue.revision : null;
    const model = effective.generation?.text?.model ?? made.defaults.model;
    const earlier = turns.findLast((each) => each.model !== null)?.model ?? null;
    const apply = (): void => {
      turn.model = model;
    };
    if (earlier !== null && !resumed && attempt === 1) {
      await switchingModel(
        env,
        { sessionId, tenant: session.tenant, turnId, sessionType: session.sessionType },
        { from: earlier, to: model, reason: turnSwitchReason(request.settings?.generation?.text?.model, model) },
        apply,
      );
    } else {
      apply();
    }
    turn.harness = made.harness.name;
    delete turn.metadata[SubAgentExecutionMetadata.Result];
    const decided = turn.snapshot["separators"];
    const separators: TurnSeparator[] = Array.isArray(decided)
      ? (decided as TurnSeparator[])
      : separatorsFor(
          resumed || attempt > 1 ? null : factsOfLast(turns),
          { model, reasoning: reasoningOf(effective), harness: made.harness.name, arrivedAt: request.queuedAt ?? turn.startedAt, folders },
          resumed || attempt > 1 ? null : branchedFromOf(session, turns),
          clockTimeZone(env.clock),
        );
    const skillLoaded = turn.snapshot["skill_loaded"] as SkillLoad | undefined;
    const storedCwd = turn.snapshot["workspace_cwd"];
    const workspaceCwd = typeof storedCwd === "string" || storedCwd === null ? storedCwd : builtAgentValue?.workspaceCwd;
    turn.snapshot = {
      separators,
      ...(workspaceCwd === undefined ? {} : { workspace_cwd: workspaceCwd }),
      ...(builtAgentValue?.harnessCwd === undefined ? {} : { harness_cwd: builtAgentValue.harnessCwd }),
      ...(folders === null ? {} : { workspace: folders.map((folder) => ({ path: folder.path, branch: folder.branch })) }),
      ...(skillLoaded !== undefined ? { skill_loaded: skillLoaded } : {}),
      session_type: session.sessionType,
      graph: runtime !== null ? runtime.graph : null,
      type_settings_version: ran.typeSettingsVersion,
      session_settings_version: ran.sessionSettingsVersion,
      ...(binding === null ? {} : { agent_revision: binding.agentRevision }),
      settings: jsonCopy(effective),
      definition: builtAgentValue !== null ? { ...builtAgentValue.definition } : {},
    };
    await uow.turns.save(turn);
    await uow.commit();
    // What context preparation embedded is kept even if the process stops in the loop.
    await spend.write(env);
    if (!Array.isArray(decided)) {
      for (const separator of separators) {
        await events.emit(TurnSeparatorEventSchema, { separator });
      }
      if (skillLoaded !== undefined) {
        await events.emit(SkillLoadedEventSchema, { skills: [...skillLoaded.skills], unresolved: [...skillLoaded.unresolved], tools: [] });
      }
    }
    await prepared(events, {
      sessionType: session.sessionType,
      graph: runtime !== null ? runtime.graph : null,
      harness: turn.harness,
      typeSettingsVersion: ran.typeSettingsVersion,
      agentRevision: turn.agentRevision,
      model: turn.model,
      historyTurns: turns.length,
      memories: recall !== null ? recall.candidates.length : 0,
      settings: turn.snapshot["settings"],
    });
    const answering = approver;
    let allowance: Promise<number> | undefined;
    const opening = request.message;
    journal.startHeartbeat(env.heartbeatSeconds, () => env.clock.now(), {
      onCancel: (reason) => run.cancel(reason),
      onSteer: (steer) => run.steer(steer),
      resultBudget: () => allowance ??= resultBudget(env, model, effective.generation?.text?.maxOutputTokens ?? 0)
        .then(limit => Math.max(0, limit - messageInputTokens(typeof opening === "string" ? aiMessageFromText(AiRole.USER, opening) : opening))),
      onAnswer: answering !== null ? (answer) => answering.deliver(answer) : null,
      poll: env.cancelPollSeconds,
      wake: env.wakeups !== null ? env.wakeups.event(turnId) : null,
    });
    const hookScope = hookEvents !== null ? hookEvents.scope(session) : null;
    let agentRun: AiAgentRun;
    if (resumed) {
      agentRun = (await resumption(env, made, turn, history, request, effective, events.seq, hookScope, sourceJournal.steerDelivery, compaction)).run;
    } else {
      let context: AiAgentContext | null = null;
      if (history.length > 0) {
        const rebuilt = await made.contextFrom(history, { model: effective.generation?.text?.model ?? null, conversationId: sessionId.replaceAll("-", "") });
        if (isAiCallError(rebuilt)) {
          throw new SessionRefused("history_unusable", `the stored history cannot be continued: ${rebuilt.message}`);
        }
        // A block of any timeline: a branch reuses one whose turns it all has.
        const stored = await uow.summaries.coveringTurnsOfSession(sessionId, handed.map(([earlier]) => earlier.id));
        context = { ...rebuilt, availableSummaries: availableCheckpoints(stored, handed) };
      }
      const permissions = aiPermissionSettingsNarrowed(made.defaults.permissions, effective.permissions);
      if (workflow?.recordInputBeforePrepare && !run.signal.aborted) {
        const original = typeof request.message === "string" ? aiMessageFromText(AiRole.USER, request.message) : request.message;
        const messageId = original.id ?? turnId.replaceAll("-", "");
        recordedInput = aiMessageWithId(aiMessageWithCaller(original, original.caller ?? request.caller), messageId);
        if (await uow.messages.get(turnId, messageId) === null) {
          await sourceJournal.record(recordedInput);
          await events.emit(AiMessageAppendedEventSchema, {
            message: recordedInput, messageId, index: history.length, producedBy: AiMessageSource.Request,
          }, { sessionEvent: false });
        }
        if (title && effective.operations?.title?.enabled !== false) {
          await recordTitleFromInput(env, session, sourceJournal, timeline.id, turnId, recordedInput);
        }
      }
      const input = await workflow?.prepare(run.signal, () => run.cancel("the workflow was stopped"));
      const submitted = recordedInput ?? request.message;
      const submittedMessage = typeof submitted === "string" ? aiMessageFromText(AiRole.USER, submitted) : submitted;
      const instructions = input == null ? request.instructions : [made.defaults.instructions, request.instructions, input.instructions].filter(Boolean).join("\n\n");
      if (title && effective.operations?.title?.enabled !== false) {
        startTitleAlongsideTurn(env, {
          sessionId,
          turnId,
          timelineId: timeline.id,
          agent: made,
          message: submittedMessage,
          main: model,
          operations: effective.operations,
          caller: request.caller,
          systemPrompt: instructions ?? made.defaults.instructions ?? null,
        });
      }
      const message = input?.note === undefined ? submitted : aiMessageWithTurnNote(
        submittedMessage,
        history,
        input.note,
      );
      agentRun = made.request(message, {
        context,
        caller: request.caller,
        conversationId: sessionId.replaceAll("-", ""),
        instructions,
        stream: request.stream,
        metadata: request.metadata,
        settings: effective,
        jobs: new SessionJobHost(env, sessionId, turnId, env.worker),
        ...(typeof permissions === "string" ? {} : { assignmentRunner: options.delegates(env, sessionId, turnId, explicitApprover, permissions) }),
        turnId,
        seq: events.seq,
        traceparent: request.traceparent,
        recall,
        hooks: hookScope,
        steerDelivery: sourceJournal.steerDelivery,
        compaction,
      });
    }
    agentRun.onEvent(events.saw);
    agentRun.onEvent(sourceJournal.observeActivity);
    if (tracer !== null) {
      agentRun.onEvent((event) => { if (!wasRecordedEarly(event)) return tracer.sink(event); });
    }
    if (publish !== null) {
      agentRun.onEvent((event) => { if (!wasRecordedEarly(event)) return publish(event); });
    }
    run.attach(agentRun);
    services.activate();
    for await (const item of spend.iterate(agentRun)) {
      if (isAgentResponse(item)) {
        response = item;
      } else {
        yield item;
      }
    }
    if (response === null) {
      throw new Error("the loop ended without a response");
    }
    services.close();
    await journal.stopHeartbeat();
    await journal.flush();
    // Before the close, so the turn's total has them.
    await spend.write(env);
    if (env.wakeups !== null) {
      env.wakeups.release(turnId);
    }
    loopEnded = true;
  } catch (error) {
    services?.close();
    handled = true;
    await failed(env, error, { turnId, journal, events, holder, spanId, tracer });
    await spend.write(env);
    throw error;
  } finally {
    releaseUnit?.();
    services?.close();
    if (!loopEnded) await workflow?.finish(null);
    if (!handled && !loopEnded) {
      await failed(env, new StoppedIterating(), { turnId, journal, events, holder, spanId, tracer });
    }
  }
  if (response === null || agent === null || journal === null || journalPolicy === null) {
    return;
  }
  const done: AiAgentResponse = response;
  if (done.suspension !== null) {
    await workflow?.finish(null);
    const waiting = await suspend(env, sessionId, turnId, done, events, holder);
    endFeed(env, turnId, waiting.state);
    await finishTrace(env, spanId, tracer);
    yield { kind: "turn_result", turn: waiting, response: done, nextTurn: null } satisfies TurnResult;
    return;
  }
  const [closed, nextTurn] = await closeOnceMore(env, sessionId, turnId, done, events, holder).catch(async (error: unknown) => {
    if (workflow !== null) {
      await env.uow.rollback();
      await workflow.finish(null);
    }
    throw error;
  });
  await saveHarnessSession(env, session, timeline, closed, done, builtAgentValue);
  endFeed(env, turnId, closed.state);
  await afterTurnClosedCheckpoint(env, sessionId, closed.request);
  await workflow?.finish(done);
  await finishTrace(env, spanId, tracer);
  const hasGraph = agent.harness.capabilities.graph;
  if (closed.state === SessionTurnState.FinalAnswer && done.context !== null && hasAfterTurnWork(journalPolicy, hasGraph)) {
    if (env.startFacts !== undefined) {
      // Once the turn is saved as final_answer, memory extraction, turn summarization and any remaining post-turn side calls run apart in parallel; the turn does not wait.
      const policy = !hasGraph && env.startTitle !== undefined ? { ...journalPolicy, title: false } : journalPolicy;
      if (hasAfterTurnWork(policy, hasGraph)) {
        startFactsAfterTurn(env, { sessionId, turnId, timelineId: timeline.id, agent, agentContext: done.context, policy });
      }
    } else if (!hasGraph) {
      await runAfterTurn(env, agent, done.context, session, afterTurnPolicyOf(journalPolicy, timeline.id, false), journal, turnId);
    }
  }
  await endEdges(env, turnId);
  yield { kind: "turn_result", turn: closed, response: done, nextTurn } satisfies TurnResult;
}

export type DelegateRunnerFactory = AssignmentRunnerFactory;
