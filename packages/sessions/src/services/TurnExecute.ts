/** Steps ④ to ⑧: claim, prepare, build the agent, run the loop and close the turn (`runTurn` is a whole turn in one call). */

import { type AiAgent, type AiAgentConfig, operationSettings, type AiAgentResponse, type AiAgentRun } from "@agent-harness/agent";
import type { IAiDelegateRunner } from "@agent-harness/agent/Delegates";
import type { AiRecall } from "@agent-harness/agent/records/Recall";
import { budgeted } from "@agent-harness/agent/records/Recall";
import type { AiApprover } from "@agent-harness/agent/tools/Approval";
import { aiPermissionSettingsNarrowed, type AiPermissionSettings } from "@agent-harness/agent";
import { type AiCaller, OPERATIONS, clockTimeZone, isAiCallError, type AiMessage } from "@agent-harness/core";
import { HostLogKind, HostLogLevel, hostLog } from "@agent-harness/core/HostLog";
import { jsonCopy } from "@agent-harness/core/JsonCopy";
import { SessionApprover } from "../Answers";
import { isBuiltAgent } from "../Agents";
import { holdTurnUnit } from "../TurnUnits";
import { runAfterTurn } from "./SessionSideCalls";
import { fittedTurns } from "../Context";
import { SessionRefused } from "../Errors";
import { graphKind } from "../graphs/Kinds";
import { hydrateTurns } from "../Hydrate";
import { SessionHookEvents } from "../Hooks";
import { switchingModel, turnSwitchReason } from "../ModelSwitch";
import { SessionJournal, journalPolicyOf } from "../Journal";
import { turnServices } from "../TurnServices";
import { SkillLoadedEventSchema, TurnSeparatorEventSchema } from "../Events";
import { recallCandidates, recallPolicy } from "../Recall";
import type { Session, SessionTimeline, SessionTurn, SessionTurnTrace } from "../records";
import { newSessionTurnTrace, sessionTurnResuming } from "../records";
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
import { closeOnceMore, endFeed, finishTrace, suspend } from "./TurnClose";

import { newTurnRequest, turnMemoryTags, turnRequestOf } from "./TurnRequest";
import { extractionLabelsOf } from "./SessionMemoryLabels";
import { type SkillLoad, createTurn, loadRunSettings, turnSettings, withFactLabels } from "./TurnStart";
import { INLINE, type TurnResult } from "./TurnTypes";

/**
 * Makes what runs a delegate of the agent: a child session of the turn (`SessionSubAgents.ts`). Injected, so the turn runner
 * does not import the sub-agent runner, which starts and executes turns itself. `explicit` is the approver the host gave
 * the lead's run, before the session approver below.
 */
/** The `wake` option of `agentFor` for a turn a reaction woke; nothing for any other turn. */
/** The workspace probe's answer; null when there is no probe or it failed (a separator is only a label: it never fails a turn). */
async function probeFolders(env: SessionEnv, sessionId: string): Promise<readonly WorkspaceFolderFact[] | null> {
  try {
    // through the turn's own unit: a unit of its own would wait for the lease the turn holds
    return env.workspaceProbe === undefined || env.workspaceProbe === null ? null : await env.workspaceProbe.folders(sessionId, env.uow);
  } catch (error) {
    hostLog(HostLogLevel.Warn, HostLogKind.WorkspaceProbe, { sessionId, error: error instanceof Error ? error.message : String(error) });
    return null;
  }
}

function wakeOption(metadata: Readonly<Record<string, string>>): { readonly wake?: TrustedWake } {
  const wake = trustedWakeOf(metadata);
  return wake === null ? {} : { wake };
}

export type DelegateRunnerFactory = (
  env: SessionEnv,
  sessionId: string,
  turnId: string,
  explicit: AiApprover | null,
  permissions: AiPermissionSettings,
) => IAiDelegateRunner;

/** Start a turn and execute it here, in one call: yields the loop's events and, last, a `TurnResult`. */
export async function* runTurn(
  env: SessionEnv,
  session: Session,
  timeline: SessionTimeline,
  message: string | AiMessage,
  options: {
    readonly caller: AiCaller;
    readonly run: ISessionRun;
    readonly delegates: DelegateRunnerFactory;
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
  // the turn exists, and `inFlight` guards the session from here
  await env.uow.commit();
  for await (const item of executeClaimed(env, session, timeline, turn, { run: options.run, delegates: options.delegates })) {
    yield item;
  }
}

/** Steps ⑤ to ⑧ for a turn that is `running` and claimed by the caller: prepare, build, run the loop, close the turn. */
export async function* executeClaimed(
  env: SessionEnv,
  session: Session,
  timeline: SessionTimeline,
  turn: SessionTurn,
  options: { readonly run: ISessionRun; readonly delegates: DelegateRunnerFactory },
): AsyncGenerator<unknown, void, undefined> {
  const run = options.run;
  const uow = env.uow;
  const request = turnRequestOf(turn.request);
  const ran = await loadRunSettings(env, session);
  let config = withTrustedWake(ran.config, request.metadata);
  const runtime = ran.runtime;
  // the spec the agent source builds the turn from
  const spec = request.agent ?? (await latestSpec(uow, session));
  if (spec !== null && !spec.remembers) {
    // the client turned memory off: no recall, no facts kept, no tool
    config = withoutMemory(config);
  }
  const policy = {
    ...journalPolicyOf(runtime !== null ? graphKind(runtime.graph) : null, config, timeline.id),
    memoryTags: turnMemoryTags(request),
  };

  // ⑤ the turns before this one
  const turns = [...(await uow.turns.onTimeline(timeline.id, { throughDepth: turn.depth - 1 }))];
  const grouped = hydrateTurns(turns, await uow.messages.ofTurns(turns.map((earlier) => earlier.id)));
  // what the turn is handed: their facts are in context already
  const handed = fittedTurns(grouped, operationSettings(config.operations, OPERATIONS["summaries.session"].id).options);
  const history = handed.flatMap(([, group]) => [...group]);

  // a turn taken up again after it waited for a person
  const resumed = sessionTurnResuming(turn);
  // without a trace there are no spans to count: a resume is a second run
  let attempt = resumed ? 2 : 1;
  let span: SessionTurnTrace | null = null;
  if (env.trace !== null) {
    // the span is in the manifest from the start, so a turn that dies still has one, open; a resume is a new span: the
    // first ended when the turn suspended
    attempt = (await uow.traces.ofTurn(turn.id)).length + 1;
    span = newSessionTurnTrace({
      sessionId: session.id,
      turnId: turn.id,
      attempt,
      blobRef: tracePrefix(session.id, turn.id, attempt),
      format: TRACE_FORMAT,
      startedAt: turn.startedAt ?? env.clock.now(),
    });
    await uow.traces.add(span);
  }
  await uow.turns.save(turn);
  // what the claim wrote, and the span, are there for everyone from here
  await uow.commit();

  const sessionId = session.id;
  const turnId = turn.id;
  // the run's own claim: a turn taken over meanwhile is no longer its to close
  const holder = turn.claimedBy;
  let response: AiAgentResponse | null = null;
  let journal: SessionJournal | null = null;
  let services: ReturnType<typeof turnServices> | null = null;
  let releaseUnit: (() => void) | null = null;
  const tracer: TraceWriter | null =
    env.trace !== null && traceSettings(env.trace).write && span !== null ? traceWriterFor(env.trace, span.blobRef) : null;
  const spanId = span !== null ? span.id : null;
  const publish = env.feed !== null ? env.feed.publisher(turnId) : null;
  // what the session layer writes before the loop that is a hook event (`session_start`), told to the run
  const hookEvents = env.hooks !== null ? new SessionHookEvents() : null;
  const events = new TurnEvents(session, turn, {
    caller: request.caller,
    now: () => env.clock.now(),
    sinks: [tracer?.sink, publish, hookEvents?.sink].filter((sink) => sink !== null && sink !== undefined),
    tracer,
    // a resume numbers on from where the turn stopped
    seq: resumed ? Number(turn.suspension["seq"] ?? 0) : 0,
  });
  let handled = false;
  let loopEnded = false;
  let agent: AiAgent | null = null;
  try {
    const requests =
      attempt === 1
        ? (await uow.requests.ofSession(session.id))
            .filter((each) => each.appliedToTurnId === turnId)
            .sort((a, b) => a.seq - b.seq)
        : [];
    await beforeTheLoop(events, session, turn, {
      firstOfSession: turn.depth === 1 && timeline.parentTimelineId === null,
      requests,
      queuedAt: request.queuedAt,
      attempt,
      inline: turn.claimedBy === INLINE,
    });
    // ⑥
    journal = new SessionJournal(uow, session, turn, policy, {
      edges: true,
      embeddingModel: sessionEmbeddingOf(env)?.model ?? null,
      screen: env.screen,
      offering: offeringPricesOf(env.client),
      hooks: env.hooks,
    });
    const sourceJournal = journal;
    // the tools of this turn read through its unit: one of their own would wait for the lease this one holds
    releaseUnit = holdTurnUnit(sessionId, uow);
    services = turnServices(env, sourceJournal, sessionId, turnId);
    if (env.agents === null) {
      // `ensureCanRun` refused a run without one
      throw new SessionRefused("no_agent_source", "this environment has no agent source: nothing can run a turn");
    }
    const built = await env.agents.agentFor(session, config, {
      runtime,
      binding: ran.binding ?? null,
      ...wakeOption(request.metadata),
      services: services.services,
      commit: withReading(sourceJournal.commit, async (read) => await sourceJournal.reading(read)),
    });
    const builtAgentValue = isBuiltAgent(built) ? built : null;
    const made: AiAgent = isBuiltAgent(built) ? built.agent : built;
    agent = made;
    if (env.files !== null) {
      // a reference to one of this session's files is followed when a call goes out, never stored
      made.resolveFilesWith(sessionFileResolver(env, session));
    }
    // every call priced at the tenant's prices, as the ledger prices it
    made.priceWith(journal);
    if (env.hooks !== null) {
      // the deployment's hooks run before the agent's own, for every turn of the session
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
    if (policy.memory) {
      // the label registry as the extraction operation's own argument: it chooses among them (`FactExtraction`)
      effective = withFactLabels(effective, await extractionLabelsOf(uow, session.tenant, policy.memoryLabelsMode));
    }
    // the approver the host gave this run, before the session approver below: what its delegates are lent (SessionSubAgents.ts)
    const explicitApprover = made.approver;
    let approver: SessionApprover | null = null;
    const suspends = made.settings.wait?.suspend === true || effective.wait?.suspend === true;
    if (made.approver === null && !suspends) {
      // a person answers a held call from anywhere (`answerTurn`)
      const sessionApprover = new SessionApprover();
      approver = sessionApprover;
      made.approveWith(async (ask) => await sessionApprover.respond(ask));
    }
    // what a resumed turn recalled is on its record: it never looks again
    let recall: AiRecall | null = null;
    const recalling = !resumed ? recallPolicy(config, runtime) : null;
    if (recalling !== null) {
      recall = await recallCandidates(env, session, recalling, request.message, {
        caller: request.caller,
        handed: new Set(handed.map(([earlier]) => earlier.id)),
        access: memoryAccess(built),
        boostTags: policy.memoryTags,
      });
      if (recall !== null && !made.harness.capabilities.graph) {
        // a harness with its own loop (a CLI) has no `memory_recall` node to judge and cut them: every fact it is
        // handed is given (`drive.recallInto`), so the budget is applied here, best first
        const kept = budgeted(recall.candidates, recalling.maxItems, recalling.maxTokens);
        recall = { ...recall, candidates: kept };
      }
    }
    turn.agentRevision = builtAgentValue !== null ? builtAgentValue.revision : null;
    const model = effective.generation?.text?.model ?? made.defaults.model;
    // the model of the turn against the session's previous turn's: a switch only when there is one and it differs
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
    // what changed since the timeline's previous turn: decided once (a turn taken up again keeps what it had), and told
    // in the trace on its first run only
    const decided = turn.snapshot["separators"];
    // the git folders and their branches, read once at the turn's first start and kept (a retry reads what was written)
    const keptFolders = workspaceOfTurn(turn);
    const folders = keptFolders ?? (await probeFolders(env, sessionId));
    const separators: TurnSeparator[] = Array.isArray(decided)
      ? (decided as TurnSeparator[])
      : separatorsFor(
          resumed || attempt > 1 ? null : factsOfLast(turns),
          { model, reasoning: reasoningOf(effective), arrivedAt: request.queuedAt ?? turn.startedAt, folders },
          resumed || attempt > 1 ? null : branchedFromOf(session, turns),
          clockTimeZone(env.clock),
        );
    // what the message loaded, put on the row by `createTurn`: kept, and told with the separators
    const skillLoaded = turn.snapshot["skill_loaded"] as SkillLoad | undefined;
    turn.snapshot = {
      separators,
      ...(folders === null ? {} : { workspace: folders.map((folder) => ({ path: folder.path, branch: folder.branch })) }),
      ...(skillLoaded !== undefined ? { skill_loaded: skillLoaded } : {}),
      session_type: session.sessionType,
      graph: runtime !== null ? runtime.graph : null,
      type_settings_version: ran.typeSettingsVersion,
      session_settings_version: ran.sessionSettingsVersion,
      ...(ran.binding === undefined || ran.binding === null ? {} : { agent_revision: ran.binding.agentRevision }),
      settings: jsonCopy(effective),
      definition: builtAgentValue !== null ? { ...builtAgentValue.definition } : {},
    };
    await uow.turns.save(turn);
    // what the turn ran with is on its row before the loop starts, and before the beat does
    await uow.commit();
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
    // a cancel, or a steer, asked for elsewhere reaches this run (at once, when this process is poked)
    const answering = approver;
    journal.startHeartbeat(env.heartbeatSeconds, () => env.clock.now(), {
      onCancel: (reason) => run.cancel(reason),
      onSteer: (steer) => run.steer(steer),
      onAnswer: answering !== null ? (answer) => answering.deliver(answer) : null,
      poll: env.cancelPollSeconds,
      wake: env.wakeups !== null ? env.wakeups.event(turnId) : null,
    });
    const hookScope = hookEvents !== null ? hookEvents.scope(session) : null;
    let agentRun: AiAgentRun;
    if (resumed) {
      // ⑦ the turn goes on from where it stopped: the transcript it stopped with, and what arrived for it
      agentRun = (await resumption(env, made, turn, history, request, effective, events.seq, hookScope)).run;
    } else {
      let context = null;
      if (history.length > 0) {
        const rebuilt = await made.contextFrom(history, { conversationId: sessionId.replaceAll("-", "") });
        if (isAiCallError(rebuilt)) {
          throw new SessionRefused("history_unusable", `the stored history cannot be continued: ${rebuilt.message}`);
        }
        context = rebuilt;
      }
      // ⑦
      // Invalid permission requests are still refused by the run's ordinary validation, before any delegation can happen.
      const permissions = aiPermissionSettingsNarrowed(made.defaults.permissions, effective.permissions);
      agentRun = made.request(request.message, {
        context,
        caller: request.caller,
        conversationId: sessionId.replaceAll("-", ""),
        instructions: request.instructions,
        stream: request.stream,
        metadata: request.metadata,
        settings: effective,
        // background tools start their jobs here: stored, run in this process, and delivered by `deliverJob`
        jobs: new SessionJobHost(env, sessionId, turnId, env.worker),
        // a delegate of the agent runs in a child session of this turn
        ...(typeof permissions === "string" ? {} : { delegateRunner: options.delegates(env, sessionId, turnId, explicitApprover, permissions) }),
        // the loop's events are this turn's, numbered on after the session layer's
        turnId,
        seq: events.seq,
        traceparent: request.traceparent,
        recall,
        hooks: hookScope,
      });
    }
    // the last number the loop used: the session layer goes on after it
    agentRun.onEvent(events.saw);
    if (tracer !== null) {
      // every event, commit and observe, in order
      agentRun.onEvent(tracer.sink);
    }
    if (publish !== null) {
      // and the readers of the feed see the same
      agentRun.onEvent(publish);
    }
    run.attach(agentRun);
    services.activate();
    for await (const item of agentRun) {
      if (isAgentResponse(item)) {
        response = item;
      } else {
        yield item;
      }
    }
    if (response === null) {
      throw new Error("the loop ended without a response");
    }
    // the loop is over: the unit of work is the runner's again
    services.close();
    await journal.stopHeartbeat();
    if (env.wakeups !== null) {
      env.wakeups.release(turnId);
    }
    loopEnded = true;
  } catch (error) {
    services?.close();
    handled = true;
    await failed(env, error, { turnId, journal, events, holder, spanId, tracer });
    throw error;
  } finally {
    releaseUnit?.();
    services?.close();
    if (!handled && !loopEnded) {
      // the consumer stopped iterating (the Python `GeneratorExit`): the turn is closed as canceled
      await failed(env, new StoppedIterating(), { turnId, journal, events, holder, spanId, tracer });
    }
  }
  if (response === null || agent === null || journal === null) {
    return;
  }
  const done: AiAgentResponse = response;
  if (done.suspension !== null) {
    // ⑧ it waits for a person: nothing is closed, and the turn is not ended
    const waiting = await suspend(env, sessionId, turnId, done, events, holder);
    await finishTrace(env, spanId, tracer);
    endFeed(env, turnId, waiting.state);
    yield { kind: "turn_result", turn: waiting, response: done, nextTurn: null } satisfies TurnResult;
    return;
  }
  // ⑧
  const [closed, nextTurn] = await closeOnceMore(env, sessionId, turnId, done, events, holder);
  await finishTrace(env, spanId, tracer);
  endFeed(env, turnId, closed.state);
  if (!agent.harness.capabilities.graph) {
    // no nodes ran, so what they would have made is made now
    await runAfterTurn(env, agent, done.context, session, policy, journal, turnId);
  }
  await endEdges(env, turnId);
  yield { kind: "turn_result", turn: closed, response: done, nextTurn } satisfies TurnResult;
}
