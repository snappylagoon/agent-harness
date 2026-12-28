import type { AgentClient, AiClient } from "@agent-harness/client-sdk";
import { DEFAULT_PROJECT_AGENT, LEGACY_PROJECT_AGENT } from "@agent-harness/client-sdk";
import { CONTEXT_REFERENCE_KINDS, ContextReferenceKind } from "@agent-harness/core/ContextReferenceKind";
import { AiErrorCode } from "@agent-harness/core/ErrorCodes";
import { TURN_TRIGGERS, WireErrorCode } from "@agent-harness/client-sdk";
import { Failure, createFakeLocal, fail } from "@agent-harness/client-sdk/testing";
import type { FakeLocal, Script, StreamScript } from "@agent-harness/client-sdk/testing";

import { EventType, toWire } from "@agent-harness/event-bus";
import type { Retention } from "@agent-harness/event-bus";

import { FeedKind } from "../feed/Kinds";
import { createDemoBus, dropped } from "./Bus";
import { createAutomation } from "./Automation";
import type { DemoBus } from "./Bus";
import { demoActivity } from "./Activity";
import { createAdmin, DEMO_EMBEDDING_ADDRESS, DEMO_PRICES } from "./Admin";
import { createAgents } from "./Agents";
import { createSessionAgents } from "./SessionAgents";
import { demoCache } from "./Composition";
import { createMarketplace } from "./Marketplace";
import { SKILLS, createCommands, userContent, withSkillMentions } from "./Commands";
import type { DemoCommandLine } from "./Commands";
import type { DemoContext } from "./Context";
import { createFiles, createHistorySearch } from "./Files";
import { createFileTree } from "./FileTree";
import { createFolders } from "./Folders";
import { createMcp } from "./Mcp";
import { createModelCatalogue } from "./ModelCatalogue";
import { createTokens } from "./Tokens";
import { createOperations } from "./Operations";
import { createIssues } from "./Issues";
import { createLabels } from "./Labels";
import { createHarnesses } from "./Harnesses";
import { AccountUsageKind, UsageAccountId } from "@agent-harness/protocol";
import type { DemoIssues } from "./Issues";
import { createSpeech } from "./Speech";
import { createTerminals } from "./Terminals";
import { createWebhooks } from "./Webhooks";
import { createBranchChanges } from "./BranchChanges";
import { createGitBranches } from "./GitBranches";
import { createGit } from "./Git";
import { createForgeIssues } from "./ForgeIssues";
import { createPullRequests } from "./PullRequests";
import { createProjects } from "./Projects";
import { createPrompts } from "./Prompts";
import { createSystemPrompt } from "./SystemPrompt";
import { createVersions } from "./Versions";
import { createDemoAi } from "./Ai";
import { createMemory } from "./Memory";
import { createQueue } from "./Queue";
import { createUi } from "./Ui";
import { createNotifications } from "./Notifications";
import type { DemoNotifications } from "./Notifications";
import type { DemoUi } from "./Ui";
import type { DemoQueue } from "./Queue";
import { demoChoiceOf, demoSeparators } from "./Separators";
import type { DemoBranch, DemoSeparator } from "./Separators";
import { createTraces } from "./Traces";


export type DemoOptions = {
  readonly delayMs?: number;
  readonly validate?: boolean;
  readonly operator?: boolean;
  readonly clock?: () => Date;
  readonly timeZone?: string;
  readonly terminals?: boolean;
  readonly eventTypes?: readonly string[] | null;
  readonly retention?: Retention;
};

export type DemoBackend = FakeLocal & {
  readonly client: AgentClient;
  readonly ai: AiClient;
  readonly setUi: DemoUi["setUi"];
  readonly setPlugins: DemoUi["setPlugins"];
  readonly bus: DemoBus["bus"];
  readonly faults: DemoBus["faults"];
  readonly linkIssue: DemoIssues["link"];
  readonly notifications: Pick<DemoNotifications, "publish" | "raise">;
  readonly queue: Pick<DemoQueue, "hold" | "addInternal">;
};

type Line = { readonly v: 1; readonly c: string; readonly e: Record<string, unknown> };

export type DemoTool = { callId: string; toolUseId: string; name: string; input: Record<string, unknown>; state: string; output: string | null; deniedBy: string | null };

export type DemoScript = { command: string; hold: boolean; fail: boolean; answer: string; tokens: number };

export type DemoTurn = {
  externalRef?: string | null;
  id: string;
  sessionId: string;
  timelineId: string;
  depth: number;
  state: string;
  userText: string;
  command?: DemoCommandLine;
  references?: readonly { readonly kind: string; readonly id: string; readonly label?: string }[];
  userMessageId: string;
  answerText: string;
  answerMessageId: string | null;
  tool: DemoTool | null;
  assignments: DemoTool[];
  scripted?: DemoScript;
  assistantPreamble: string;
  askId: string | null;
  feed: Line[];
  ended: boolean;
  canceled: boolean;
  waiters: (() => void)[];
  decision: ((approved: boolean) => void) | null;
  createdAt: string;
  endedAt: string | null;
  model: string;
  reasoning: string | null;
  separators: DemoSeparator[];
  folders?: Record<string, string | null>;
  copied?: boolean;
  branchedFrom?: DemoBranch;
  trigger?: string;
  jobId?: string;
};

export type DemoSession = { id: string; title: string | null; agentRef: string; sessionType?: string; labels: Record<string, string>; state: "active" | "closed"; timelines: string[]; activeTimelineId: string; parentSessionId: string | null; forkedFromSessionId: string | null; forkedFromTurnId: string | null; createdAt: string; updatedAt: string; lastUserRequestAt?: string | null; activity: number; members?: Record<string, string[]>; branches?: Record<string, { parent: string; from: string | null; reason: "regenerate" | "edit" }> };

type DemoReasoning = { readonly efforts: readonly string[]; readonly mandatory: boolean; readonly defaultEffort?: string };
type DemoModel = { readonly address: string; readonly providerId: string; readonly modelId: string; readonly name: string; readonly enabled: boolean; readonly lab?: { readonly id: string; readonly name: string }; readonly reasoning?: DemoReasoning; readonly outputModalities?: readonly string[] };

const CLAUDE = { id: "anthropic", name: "Anthropic" };
const ADAPTIVE = ["low", "medium", "high", "xhigh", "max"];
const claude = (id: string, name: string, reasoning?: DemoReasoning): DemoModel => ({ address: `bedrock-eu:eu.anthropic.${id}`, providerId: "bedrock-eu", modelId: `eu.anthropic.${id}`, name, enabled: true, lab: CLAUDE, ...(reasoning === undefined ? {} : { reasoning }) });
const atlas = (id: string, name: string, reasoning?: DemoReasoning): DemoModel => ({ address: `northwind:${id}`, providerId: "northwind", modelId: id, name, enabled: true, lab: { id: "northwind", name: "Northwind" }, ...(reasoning === undefined ? {} : { reasoning }) });

const lab = (id: string, name: string, models: readonly (readonly [string, string])[]): DemoModel[] =>
  models.map(([modelId, title]) => ({ address: `${id}:${modelId}`, providerId: id, modelId, name: title, enabled: true, lab: { id, name } }));

const MODELS: readonly DemoModel[] = [
  { address: "demo:fast", providerId: "demo", modelId: "fast", name: "Demo Fast", enabled: true },
  { address: "demo:careful", providerId: "demo", modelId: "careful", name: "Demo Careful", enabled: true, reasoning: { efforts: ["off", "low", "medium", "high"], mandatory: false } },
  claude("claude-opus-5-5", "Claude Opus 5.5", { efforts: ADAPTIVE, mandatory: true, defaultEffort: "high" }),
  claude("claude-sonnet-5-5", "Claude Sonnet 5.5", { efforts: ADAPTIVE, mandatory: true, defaultEffort: "high" }),
  claude("claude-fable-5-2", "Claude Fable 5.2", { efforts: ["off", ...ADAPTIVE], mandatory: false, defaultEffort: "medium" }),
  claude("claude-haiku-5-5", "Claude Haiku 5.5", { efforts: ["off", "low", "medium", "high"], mandatory: false, defaultEffort: "off" }),
  claude("claude-sonnet-4-5", "Claude Sonnet 4.5"),
  atlas("atlas-5", "Atlas 5", { efforts: ["off", "minimal", "low", "medium", "high", "xhigh"], mandatory: false, defaultEffort: "medium" }),
  atlas("atlas-mini", "Atlas Mini"),
  ...lab("zai", "Z.ai", [["glm-5", "GLM 5"], ["glm-5-air", "GLM 5 Air"]]),
  ...lab("moonshot", "Moonshot", [["kimi-k3", "Kimi K3"]]),
  ...lab("xai", "xAI", [["grok-5", "Grok 5"], ["grok-5-mini", "Grok 5 Mini"]]),
  ...lab("deepseek", "DeepSeek", [["deepseek-v4", "DeepSeek V4"]]),
  ...lab("qwen", "Qwen", [["qwen-4-max", "Qwen 4 Max"], ["qwen-4-plus", "Qwen 4 Plus"]]),
];

const AGENTS = ["default", "researcher"];

export const DEMO_MODEL_ADDRESSES: readonly string[] = MODELS.map((model) => model.address);
export const DEMO_AGENT_REFS: readonly string[] = AGENTS;

export function createDemoBackend(options: DemoOptions = {}): DemoBackend {
  const now = (): string => (options.clock === undefined ? new Date() : options.clock()).toISOString();
  const delayMs = options.delayMs ?? 0;
  const sleep = (): Promise<void> => (delayMs > 0 ? new Promise((resolve) => setTimeout(resolve, delayMs)) : Promise.resolve());
  let counter = 0;
  const nextId = (prefix: string): string => `${prefix}-${(counter += 1)}`;
  const demoBus = createDemoBus(() => Date.parse(now()), options.retention);
  const publish = demoBus.publish;

  const sessions = new Map<string, DemoSession>();
  const turns = new Map<string, DemoTurn>();

  const sessionView = (session: DemoSession) => ({
    id: session.id,
    agentRef: session.agentRef,
    sessionType: session.sessionType ?? "chat",
    ownerId: "demo-user",
    tenant: "demo",
    activeTimelineId: session.activeTimelineId,
    title: session.title,
    titleRunId: null,
    state: session.state,
    forkedFromSessionId: session.forkedFromSessionId,
    forkedFromTurnId: session.forkedFromTurnId,
    trigger: "manual",
    source: "demo",
    parentSessionId: session.parentSessionId,
    parentTurnId: null,
    parentCallId: null,
    idempotencyKey: null,
    labels: session.labels,
    teamRef: null,
    createdAt: session.createdAt,
    updatedAt: session.updatedAt,
  });

  const timelineView = (session: DemoSession, id: string) => ({
    id,
    sessionId: session.id,
    parentTimelineId: session.branches?.[id]?.parent ?? null,
    branchedFromTurnId: session.branches?.[id]?.from ?? null,
    branchReason: session.branches?.[id]?.reason ?? "root",
    createdBy: "demo-user",
    createdAt: session.createdAt,
  });

  const turnView = (turn: DemoTurn) => ({
    id: turn.id,
    sessionId: turn.sessionId,
    originTimelineId: turn.timelineId,
    depth: turn.depth,
    parentTurnId: null,
    originTurnId: null,
    continuesTurnId: null,
    trigger: turn.trigger ?? null,
    jobId: turn.jobId ?? null,
    agentRevision: null,
    externalRef: turn.externalRef ?? null,
    state: turn.state,
    suspendedAt: null,
    suspension: {},
    deadlineAt: null,
    inputTokens: turn.ended ? 120 : 0,
    outputTokens: turn.ended ? 40 : 0,
    ...(turn.ended ? demoCache(turn.depth) : { cacheReadTokens: 0, cacheWriteTokens: 0 }),
    stepsCount: turn.tool === null && turn.assignments.length === 0 ? 1 : 2,
    toolCallsCount: (turn.tool === null ? 0 : 1) + turn.assignments.length,
    durationMs: 0,
    waitedMs: 0,
    costUsd: turn.ended ? "0.0004" : null,
    unpricedMessages: 0,
    startedAt: turn.createdAt,
    endedAt: turn.endedAt,
    lastEventAt: turn.endedAt,
    cancelRequestedAt: turn.canceled ? turn.endedAt : null,
    cancelReason: turn.canceled ? "canceled" : null,
    cancelling: false,
    metadata: {},
    causeCategory: null,
    causeCode: null,
    causeMessage: null,
    causeDetail: null,
    errorCode: null,
    errorMessage: null,
    model: turn.model,
    harness: null,
  });

  const toolCallView = (turn: DemoTurn) => [...(turn.tool === null ? [] : [turn.tool]), ...turn.assignments].map((tool) => toolCallEntry(turn, tool));

  const toolCallEntry = (turn: DemoTurn, tool: DemoTool) => {
    const result = tool.output === null ? null : { kind: "tool_result", toolUseId: tool.toolUseId, output: tool.output, isError: false };
    return {
        turnId: turn.id,
        callId: tool.callId,
        toolUseId: tool.toolUseId,
        state: tool.state,
        deadline: null,
        call: {
          callId: tool.callId,
          toolUseId: tool.toolUseId,
          step: 1,
          name: tool.name,
          input: tool.input,
          state: tool.state,
          attempt: 1,
          sourceMessageId: `${turn.id}-m2`,
          sourceContentIndex: 1,
          resultMessageId: null,
          decidedBy: tool.deniedBy,
          deadline: null,
          dispatchedAt: null,
          resolvedAt: null,
          error: tool.state === "denied" ? { message: "denied by the person" } : null,
          result,
        },
        repairOf: null,
    };
  };

  const transcriptTurn = (turn: DemoTurn) => {
    const messages: { id: string; turnId: string; sequence: number; message: Record<string, unknown>; createdAt: string }[] = [
      {
        id: turn.userMessageId,
        turnId: turn.id,
        sequence: 1,
        message: {
          role: "user",
          content: userContent(turn.userText, turn.command),
          ...(turn.references === undefined || turn.references.length === 0 ? {} : { references: turn.references }),
        },
        createdAt: turn.createdAt,
      },
    ];
    if (turn.assignments.length > 0) {
      messages.push({
        id: `${turn.id}-m2d`,
        turnId: turn.id,
        sequence: 2,
        message: { role: "assistant", content: [{ kind: "text", text: ASSIGNING }, ...turn.assignments.map((one) => ({ kind: "tool_use", toolUseId: one.toolUseId, name: one.name, input: one.input }))] },
        createdAt: turn.createdAt,
      });
    }
    if (turn.tool !== null) {
      messages.push({
        id: `${turn.id}-m2`,
        turnId: turn.id,
        sequence: 2,
        message: {
          role: "assistant",
          content: [
            { kind: "text", text: turn.assistantPreamble },
            { kind: "tool_use", toolUseId: turn.tool.toolUseId, name: turn.tool.name, input: turn.tool.input },
          ],
        },
        createdAt: turn.createdAt,
      });
    }
    if (turn.answerMessageId !== null) {
      messages.push({ id: turn.answerMessageId, turnId: turn.id, sequence: 3, message: { role: "assistant", content: [{ kind: "text", text: turn.answerText }] }, createdAt: turn.createdAt });
    }
    return { turn: turnView(turn), messages, toolCalls: toolCallView(turn), separators: turn.separators };
  };

  /** The newest `limit` messages below `before`, with the calls they name, the way the host pages a turn. */
  const messagePage = (whole: ReturnType<typeof transcriptTurn>, before: number | undefined, limit: number) => {
    const below = whole.messages.filter((one) => before === undefined || one.sequence < before);
    const messages = below.slice(Math.max(0, below.length - limit));
    const named = new Set(messages.flatMap((one) => (one.message["content"] as { toolUseId?: string }[]).flatMap((part) => part.toolUseId ?? [])));
    return { messages, toolCalls: whole.toolCalls.filter((call) => named.has(call.toolUseId)), separators: whole.separators, olderBeforeSequence: below.length > messages.length ? messages[0]!.sequence : null };
  };

  /** `sessions.transcript` with `tail`: the opening message and the newest ones. */
  const tailedTurn = (turn: DemoTurn, tail: number | undefined) => {
    const whole = transcriptTurn(turn);
    if (tail === undefined) return whole;
    const page = messagePage(whole, undefined, tail);
    const opening = whole.messages[0]!;
    return { ...whole, messages: page.messages.includes(opening) ? page.messages : [opening, ...page.messages], toolCalls: page.toolCalls, olderBeforeSequence: page.olderBeforeSequence };
  };

  const ASSIGNING = "I will hand this out to subagents.";

  const sessionData = (session: DemoSession): Record<string, unknown> => ({ session_id: session.id, title: session.title });

  const created = (session: DemoSession): void => publish(EventType.SessionCreated, session.id, sessionData(session));

  const touch = (session: DemoSession): void => {
    session.updatedAt = now();
    session.activity = counter += 1;
    publish(EventType.SessionUpdated, session.id, sessionData(session));
  };

  type DemoJob = { id: string; sessionId: string; turnId: string; callId: string; childSessionId: string; state: string; startedAt: string; finishedAt: string | null };
  const jobs = new Map<string, DemoJob>();
  const jobOfChild = (childSessionId: string): DemoJob | undefined => [...jobs.values()].find((job) => job.childSessionId === childSessionId);
  const jobView = (job: DemoJob) => ({
    id: job.id,
    sessionId: job.sessionId,
    turnId: job.turnId,
    callId: job.callId,
    tool: "run_assignment",
    state: job.state,
    callerId: "demo-user",
    output: null,
    error: null,
    childSessionId: job.childSessionId,
    startedAt: job.startedAt,
    finishedAt: job.finishedAt,
    deliveredAt: null,
    delivery: null,
    deliveredTurnId: null,
  });
  const jobData = (job: DemoJob): Record<string, unknown> => ({ job_id: job.id, session_id: job.sessionId, status: job.state });
  const assignmentData = (job: DemoJob): Record<string, unknown> => ({ session_id: job.childSessionId, parent_session_id: job.sessionId, job_id: job.id, status: job.state });

  const settleJob = (turn: DemoTurn, state: string): void => {
    const job = jobOfChild(turn.sessionId);
    if (job === undefined || job.state !== "running") {
      return;
    }
    job.state = state === "final_answer" ? "succeeded" : state === "canceled" ? "canceled" : "failed";
    job.finishedAt = now();
    publish(job.state === "succeeded" ? EventType.JobFinished : EventType.JobFailed, job.sessionId, jobData(job));
    publish(EventType.AssignmentFinished, job.sessionId, assignmentData(job));
  };


  const emit = (turn: DemoTurn, cls: string, kind: string, fields: Record<string, unknown> = {}): void => {
    const seq = turn.feed.length + 1;
    turn.feed.push({ v: 1, c: cls, e: { kind, seq, at: now(), turnId: turn.id, ...fields } });
    const waiting = turn.waiters.splice(0);
    waiting.forEach((resolve) => resolve());
  };

  const finish = (turn: DemoTurn, state: string, persisted?: Record<string, unknown>): void => {
    turn.state = state;
    turn.ended = true;
    turn.endedAt = now();
    emit(turn, "observe", FeedKind.turnEnded, { state });
    if (persisted !== undefined) {
      emit(turn, "session", FeedKind.turnPersisted, { sessionId: turn.sessionId, state, ...persisted });
    }
    publish(state === "failed" ? EventType.TurnFailed : state === "canceled" ? EventType.TurnCancelled : EventType.TurnEnded, turn.sessionId, { session_id: turn.sessionId, turn_id: turn.id, state });
    emit(turn, "marker", FeedKind.feedEnd, { state });
    settleJob(turn, state);
    queue.drain(turn.sessionId, turn);
    reportBack(turn);
    deliverResults(sessions.get(turn.sessionId)?.parentSessionId ?? "");
    deliverResults(turn.sessionId);
  };

  const pendingResults = new Map<string, { jobId: string; block: string }[]>();

  const reportBack = (turn: DemoTurn): void => {
    const parentId = sessions.get(turn.sessionId)?.parentSessionId ?? null;
    if (parentId === null || !/\breport\b/i.test(turn.userText) || turn.canceled) {
      return;
    }
    const jobId = nextId("job");
    const status = turn.state === "final_answer" ? "done" : "failed";
    const text = status === "done" ? turn.answerText : "The subagent failed.";
    const block = `<assignment_result job="${jobId}" call="${nextId("call")}" status="${status}" session="${turn.sessionId}">\nrun_assignment ${status}\n${text}\n</assignment_result>`;
    pendingResults.set(parentId, [...(pendingResults.get(parentId) ?? []), { jobId, block }]);
  };

  const deliverResults = (sessionId: string): void => {
    const waiting = pendingResults.get(sessionId) ?? [];
    const session = sessions.get(sessionId);
    if (waiting.length === 0 || session === undefined || [...turns.values()].some((one) => one.sessionId === sessionId && !one.ended)) {
      return;
    }
    pendingResults.delete(sessionId);
    const result = newTurn(session, session.activeTimelineId, waiting.map((one) => one.block).join("\n\n"));
    result.trigger = TURN_TRIGGERS[0];
    result.jobId = waiting[0]?.jobId;
  };

  let queue: DemoQueue;

  const streamText = async (turn: DemoTurn, text: string): Promise<void> => {
    for (const word of text.split(/(?<= )/)) {
      if (turn.canceled) {
        return;
      }
      emit(turn, "observe", FeedKind.modelDelta, { messageId: `${turn.id}-live`, delta: { kind: "text", index: 0, text: word } });
      await sleep();
    }
  };

  const isChild = (turn: DemoTurn): boolean => (sessions.get(turn.sessionId)?.parentSessionId ?? null) !== null;

  const announceAssignments = async (turn: DemoTurn): Promise<void> => {
    if (turn.assignments.length === 0) {
      return;
    }
    const calls = turn.assignments.map((one) => ({ callId: one.callId, toolUseId: one.toolUseId, step: 1, name: one.name, input: one.input, state: "pending", attempt: 1 }));
    const uses = turn.assignments.map((one) => ({ kind: "tool_use", toolUseId: one.toolUseId, name: one.name, input: one.input }));
    emit(turn, "commit", FeedKind.messageAppended, { message: { role: "assistant", content: [{ kind: "text", text: ASSIGNING }, ...uses] }, index: 1 });
    emit(turn, "commit", FeedKind.toolCallsRequested, { step: 1, calls });
    for (const [at, one] of turn.assignments.entries()) {
      const call = calls[at]!;
      emit(turn, "commit", FeedKind.toolStarted, { call: { ...call, state: "running" } });
      emit(turn, "commit", FeedKind.toolResult, { call: { ...call, state: "succeeded", result: { kind: "tool_result", toolUseId: one.toolUseId, output: one.output, isError: false } }, why: "completed" });
    }
    await sleep();
  };

  const runScripted = async (turn: DemoTurn, script: DemoScript): Promise<void> => {
    const callId = nextId("call");
    const toolUseId = nextId("toolu");
    const input = { command: script.command };
    const call = { callId, toolUseId, step: 1, name: "Bash", input, state: "pending", attempt: 1 };
    turn.tool = { callId, toolUseId, name: "Bash", input, state: "running", output: null, deniedBy: null };
    emit(turn, "commit", FeedKind.messageAppended, { message: { role: "assistant", content: [{ kind: "tool_use", toolUseId, name: "Bash", input }] }, index: 1 });
    emit(turn, "commit", FeedKind.toolCallsRequested, { step: 1, calls: [call] });
    emit(turn, "commit", FeedKind.toolStarted, { call: { ...call, state: "running" } });
    if (script.hold) {
      await new Promise<boolean>((resolve) => {
        turn.decision = resolve;
      });
      turn.decision = null;
      return;
    }
    await sleep();
    const output = script.fail ? "error: the command timed out" : "ok";
    turn.tool.state = script.fail ? "failed" : "succeeded";
    turn.tool.output = output;
    emit(turn, "commit", FeedKind.toolResult, { call: { ...call, state: turn.tool.state, result: { kind: "tool_result", toolUseId, output, isError: script.fail } }, why: "completed" });
    if (script.fail) {
      finish(turn, "failed", { inputTokens: 120, outputTokens: 0, costUsd: "0.0002" });
      return;
    }
    turn.answerText = script.answer;
    turn.answerMessageId = `${turn.id}-m3`;
    emit(turn, "commit", FeedKind.messageAppended, { message: { role: "assistant", content: [{ kind: "text", text: script.answer }] }, index: 2 });
    emit(turn, "observe", FeedKind.graphEntered, { node: "afterwards", step: 1 });
    finish(turn, "final_answer", { inputTokens: 120, outputTokens: 40, costUsd: "0.0004" });
  };

  const run = async (turn: DemoTurn): Promise<void> => {
    const session = sessions.get(turn.sessionId);
    emit(turn, "session", FeedKind.turnClaimed, { sessionId: turn.sessionId, worker: "demo", queuedMs: 0, attempt: 1 });
    for (const separator of turn.separators) {
      emit(turn, "session", FeedKind.turnSeparator, { sessionId: turn.sessionId, separator });
    }
    emit(turn, "session", FeedKind.turnPrepared, {
      sessionId: turn.sessionId,
      sessionType: session?.sessionType ?? "chat",
      graph: "default",
      harness: "agent-harness",
      model: turn.model,
      historyTurns: Math.max(0, turn.depth - 1),
      memories: 0,
      settings: {},
    });
    emit(turn, "commit", FeedKind.turnStarted, { step: 1 });
    emit(turn, "commit", FeedKind.messageAppended, {
      message: {
        role: "user",
        content: userContent(turn.userText, turn.command),
        ...(turn.references === undefined || turn.references.length === 0 ? {} : { references: turn.references }),
      },
      index: 0,
    });
    emit(turn, "observe", FeedKind.graphEntered, { node: "generate", step: 1 });
    emit(turn, "observe", FeedKind.contextBuilding, { step: 1 });
    emit(turn, "commit", FeedKind.contextBuilt, { step: 1, messages: 1, tools: [], unavailable: [] });
    emit(turn, "commit", FeedKind.modelRequested, { step: 1, purpose: "turn", node: "generate", address: turn.model, messageId: `${turn.id}-live` });
    await sleep();
    await announceAssignments(turn);
    if (turn.scripted !== undefined) {
      await runScripted(turn, turn.scripted);
      return;
    }
    if (isChild(turn) && /\bhold\b/i.test(turn.userText)) {
      await new Promise<boolean>((resolve) => {
        turn.decision = resolve;
      });
      turn.decision = null;
      return;
    }
    if (isChild(turn) && /\bfail\b/i.test(turn.userText)) {
      finish(turn, "failed", { inputTokens: 120, outputTokens: 0, costUsd: "0.0002" });
      return;
    }
    const isResult = turn.trigger !== undefined || /<(?:assignment_result|delegate_result) /.test(turn.userText);
    const wantsApproval = !isResult && /approve/i.test(turn.userText);
    const wantsTool = wantsApproval || (!isResult && /tool/i.test(turn.userText));
    let answer = isResult ? "Noted the subagent's result." : `You said: ${turn.userText}`;
    if (wantsTool) {
      const name = wantsApproval ? "write_note" : "lookup";
      const callId = nextId("call");
      const toolUseId = nextId("toolu");
      const input = wantsApproval ? { title: "Demo note", body: turn.userText } : { query: turn.userText };
      turn.assistantPreamble = wantsApproval ? "I will save that as a note." : "Let me look that up.";
      await streamText(turn, turn.assistantPreamble);
      if (turn.canceled) {
        return;
      }
      const toolUse = { kind: "tool_use", toolUseId, name, input };
      emit(turn, "commit", FeedKind.messageAppended, { message: { role: "assistant", content: [{ kind: "text", text: turn.assistantPreamble }, toolUse] }, index: 1 });
      const call = { callId, toolUseId, step: 1, name, input, state: "pending", attempt: 1 };
      turn.tool = { callId, toolUseId, name, input, state: "pending", output: null, deniedBy: null };
      emit(turn, "commit", FeedKind.toolCallsRequested, { step: 1, calls: [call] });
      if (wantsApproval) {
        turn.askId = `approve:${toolUseId}`;
        turn.tool.state = "awaiting_reply";
        turn.state = "awaiting_approval";
        emit(turn, "commit", FeedKind.toolApprovalRequested, { call: { ...call, state: "awaiting_reply" }, access: "write", askId: turn.askId, accessReason: null });
        notifications.raise("approval_needed", turn.sessionId);
        emit(turn, "commit", FeedKind.turnSuspended, { node: "tools", step: 1, waiting: { askId: turn.askId } });
        const askId = turn.askId;
        publish(EventType.TurnWaiting, turn.sessionId, { session_id: turn.sessionId, turn_id: turn.id, state: turn.state, reason: "approval", ask_id: askId });
        publish(EventType.ApprovalAsked, turn.sessionId, { approval_id: askId, ask_id: askId, session_id: turn.sessionId, turn_id: turn.id, tool: turn.tool.name });
        const approved = await new Promise<boolean>((resolve) => {
          turn.decision = resolve;
        });
        turn.decision = null;
        turn.askId = null;
        // A terminal cancellation wins over the late approval continuation.
        if (!turn.canceled) {
          turn.state = "running";
        }
        publish(EventType.ApprovalSettled, turn.sessionId, { approval_id: askId, ask_id: askId, session_id: turn.sessionId, turn_id: turn.id, tool: turn.tool.name, decision: approved ? "approved" : "denied" });
        if (turn.canceled) {
          return;
        }
        publish(EventType.TurnStarted, turn.sessionId, { session_id: turn.sessionId, turn_id: turn.id, state: "running" });
        emit(turn, "commit", FeedKind.turnResumed, { node: "tools", step: 1, waitedMs: 0, resolved: approved });
        if (!approved) {
          turn.tool.state = "denied";
          turn.tool.deniedBy = "demo-user";
          emit(turn, "commit", FeedKind.toolApprovalDenied, { call: { ...call, state: "denied", decidedBy: "demo-user", error: { message: "denied by the person" } }, decidedBy: "demo-user", reason: "denied" });
          answer = "Understood, I did not save the note.";
        } else {
          emit(turn, "commit", FeedKind.toolApprovalAccepted, { call: { ...call, state: "replied", decidedBy: "demo-user" }, decidedBy: "demo-user", automatic: false });
        }
      }
      if (turn.tool.state !== "denied") {
        emit(turn, "commit", FeedKind.toolStarted, { call: { ...call, state: "running" } });
        await sleep();
        const output = wantsApproval ? "saved note 1" : `found 2 notes about "${turn.userText}"`;
        turn.tool.state = "succeeded";
        turn.tool.output = output;
        emit(turn, "commit", FeedKind.toolResult, { call: { ...call, state: "succeeded", result: { kind: "tool_result", toolUseId, output, isError: false } }, why: "completed" });
        answer = wantsApproval ? "Done: the note is saved." : `I found 2 notes about "${turn.userText}".`;
      }
    }
    if (turn.canceled) {
      return;
    }
    turn.state = "running";
    await streamText(turn, answer);
    if (turn.canceled) {
      return;
    }
    turn.answerText = answer;
    turn.answerMessageId = `${turn.id}-m3`;
    emit(turn, "commit", FeedKind.messageAppended, { message: { role: "assistant", content: [{ kind: "text", text: answer }] }, index: 2 });
    emit(turn, "commit", FeedKind.modelGenerated, { step: 1, purpose: "turn", node: "generate", address: turn.model, generation: { usage: { inputTokens: 120, outputTokens: 40 }, costUsd: "0.0004" } });
    emit(turn, "observe", FeedKind.graphEntered, { node: "afterwards", step: 1 });
    finish(turn, "final_answer", { inputTokens: 120, outputTokens: 40, ...demoCache(turn.depth), costUsd: "0.0004" });
  };

  const newTurn = (session: DemoSession, timelineId: string, text: string, settings?: unknown, command?: DemoCommandLine): DemoTurn => {
    const held = timelineTurns(session.id, timelineId);
    const depth = held.length + 1;
    const choice = demoChoiceOf(settings);
    const stamp = now();
    const previous = held.at(-1) ?? null;
    const folders = Object.fromEntries((context.gitReposOf?.(session.id) ?? []).map((repo) => [repo.path, repo.branch]));
    const separators = demoSeparators(
      previous === null ? null : { model: previous.model, reasoning: previous.reasoning, arrivedAt: previous.createdAt, folders: previous.folders ?? {} },
      { ...choice, arrivedAt: stamp, folders },
      previous?.branchedFrom !== undefined && held.every((one) => one.copied === true) ? previous.branchedFrom : null,
      options.timeZone,
    );
    const id = nextId("turn");
    const turn: DemoTurn = {
      id,
      sessionId: session.id,
      timelineId,
      depth,
      state: "running",
      userText: text,
      ...(command === undefined ? {} : { command }),
      userMessageId: `${id}-m1`,
      answerText: "",
      answerMessageId: null,
      tool: null,
      assignments: [],
      assistantPreamble: "",
      askId: null,
      feed: [],
      ended: false,
      canceled: false,
      waiters: [],
      decision: null,
      createdAt: stamp,
      endedAt: null,
      ...choice,
      separators,
      folders,
    };
    turns.set(id, turn);
    session.members?.[timelineId]?.push(id);
    if (session.title === null) {
      session.title = text.slice(0, 40);
    }
    publish(EventType.TurnStarted, session.id, { session_id: session.id, turn_id: id, state: "running" });
    touch(session);
    void run(turn);
    return turn;
  };

  const sessionOf = (id: string): DemoSession => {
    const session = sessions.get(id);
    if (session === undefined) {
      throw fail("session_not_found", `No session ${id}`);
    }
    return session;
  };

  const turnOf = (sessionId: string, turnId: string): DemoTurn => {
    const turn = turns.get(turnId);
    if (turn === undefined || turn.sessionId !== sessionId) {
      throw fail("turn_not_found", `No turn ${turnId}`);
    }
    return turn;
  };

  const timelineTurns = (sessionId: string, timelineId: string): DemoTurn[] => {
    const held = sessions.get(sessionId)?.members?.[timelineId];
    if (held !== undefined) {
      return held.map((id) => turns.get(id)).filter((turn): turn is DemoTurn => turn !== undefined);
    }
    return [...turns.values()].filter((turn) => turn.sessionId === sessionId && turn.timelineId === timelineId).sort((a, b) => a.depth - b.depth);
  };

  const waitingItems = () =>
    [...turns.values()]
      .filter((turn) => turn.askId !== null && !turn.ended)
      .map((turn) => ({
        sessionId: turn.sessionId,
        turnId: turn.id,
        turnState: turn.state,
        kind: "approval",
        askId: turn.askId!,
        tool: turn.tool?.name ?? "tool",
        input: turn.tool?.input ?? {},
        title: `Allow ${turn.tool?.name ?? "the tool"}?`,
        description: turn.userText,
        deadline: null,
      }));

  const approvalView = (item: ReturnType<typeof waitingItems>[number]) => ({
    id: item.askId,
    askId: item.askId,
    rootSessionId: item.sessionId,
    raisedSessionId: item.sessionId,
    raisedTurnId: item.turnId,
    path: [item.sessionId],
    tool: item.tool,
    input: item.input,
    title: item.title,
    description: item.description,
    createdAt: now(),
    expiresAt: null,
  });

  const claims = new Map<string, string>();
  const claimOf = (askId: string) => claims.get(askId) ?? null;
  const pendingItem = (approvalId: string) => {
    const item = waitingItems().find((one) => one.askId === approvalId);
    if (item === undefined) {
      throw fail(WireErrorCode.AskNotFound, `No pending ask ${approvalId}`);
    }
    return item;
  };

  const start = (session: DemoSession, timelineId: string, text: string, settings?: unknown, command?: DemoCommandLine) => {
    const turn = newTurn(session, timelineId, text, settings, command);
    return turn;
  };

  const startResult = (turn: DemoTurn, text: string, command?: DemoCommandLine) => ({
    request: {
      id: nextId("req"),
      sessionId: turn.sessionId,
      seq: turn.depth,
      content: {
        role: "user",
        content: userContent(text, command),
        ...(turn.references === undefined || turn.references.length === 0 ? {} : { references: turn.references }),
      },
      authorId: "demo-user",
      authorKind: "user",
      kind: "message",
      disposition: "next_turn",
      state: "applied",
      options: {},
      reason: null,
      idempotencyKey: null,
      timelineId: turn.timelineId,
      appliedToTurnId: turn.id,
      coalescedIntoId: null,
      expiresAt: null,
      createdAt: now(),
      appliedAt: now(),
    },
    turn: turnView(turn),
    queued: false,
    waitingOn: null,
    created: true,
    ignoredReferences: [],
  });

  const messageText = (message: unknown): string => {
    if (typeof message === "string") {
      return message;
    }
    const content = (message as { content?: { kind?: string; text?: string }[] }).content ?? [];
    return content.map((part) => (part.kind === "text" ? (part.text ?? "") : "")).join("");
  };

  const fileParts = (message: unknown): readonly unknown[] =>
    typeof message === "string" ? [] : ((message as { content?: { kind?: string }[] }).content ?? []).filter((part) => part.kind === "file");

  const commandOf = (params: unknown): DemoCommandLine | undefined => (params as { commandLine?: DemoCommandLine }).commandLine;

  const regenerate = (sessionId: string, turnId: string, text: string | null, onTimeline: string | undefined, settings?: unknown, named?: { readonly timelineId?: string | undefined; readonly externalRef?: string | undefined }) => {
    const session = sessionOf(sessionId);
    const seen = named?.externalRef === undefined ? undefined : [...turns.values()].find((turn) => turn.sessionId === sessionId && turn.externalRef === named.externalRef);
    if (seen !== undefined) {
      return { session: sessionView(session), timeline: timelineView(session, seen.timelineId), turn: turnView(seen), branchedFromTurnId: session.branches?.[seen.timelineId]?.from ?? null, userMessage: userMessageOf(seen.userText), sharedTurns: seen.depth - 1 };
    }
    const original = turnOf(sessionId, turnId);
    if (!original.ended) {
      throw fail("turn_in_flight", "The turn has not ended");
    }
    const source = onTimeline ?? session.activeTimelineId;
    const held = timelineTurns(sessionId, source);
    const at = held.findIndex((turn) => turn.id === turnId);
    if (at < 0) {
      throw fail("turn_not_on_timeline", "That turn is not on the timeline being branched");
    }
    const prefix = held.slice(0, at);
    if (named?.timelineId !== undefined && session.timelines.includes(named.timelineId)) {
      throw fail("timeline_exists", "A timeline with that id exists already");
    }
    const timelineId = named?.timelineId ?? nextId("timeline");
    const from = prefix[prefix.length - 1]?.id ?? null;
    session.timelines.push(timelineId);
    session.activeTimelineId = timelineId;
    session.members = { ...session.members, [timelineId]: prefix.map((turn) => turn.id) };
    session.branches = { ...session.branches, [timelineId]: { parent: source, from, reason: text === null ? "regenerate" : "edit" } };
    const turn = start(session, timelineId, text ?? original.userText, settings, text === null ? original.command : undefined);
    if (named?.externalRef !== undefined) {
      turn.externalRef = named.externalRef;
    }
    return { session: sessionView(session), timeline: timelineView(session, timelineId), turn: turnView(turn), branchedFromTurnId: from, userMessage: userMessageOf(turn.userText), sharedTurns: prefix.length };
  };

  const userMessageOf = (text: string) => ({ id: null, role: "user" as const, content: [{ kind: "text" as const, text }] });

  type Rating = {
    turnId: string;
    messageId: string | null;
    rating: 1 | 2 | 3;
    comment: string | null;
    preferredResponse: string | null;
    score: number | null;
    flagged: boolean;
  };
  const ratings = new Map<string, Rating>();
  const ratingKey = (turnId: string, messageId: string | undefined): string => `${turnId}|${messageId ?? ""}`;
  const feedbackView = (entry: Rating) => ({
    turnId: entry.turnId,
    messageId: entry.messageId,
    reviewedBy: "demo-user",
    rating: entry.rating,
    trust: "verified",
    surface: "web",
    comment: entry.comment,
    preferredResponse: entry.preferredResponse,
    score: entry.score,
    flagged: entry.flagged,
    createdAt: now(),
    updatedAt: now(),
  });
  const tally = () => {
    const counts = { "1": 0, "2": 0, "3": 0 };
    for (const entry of ratings.values()) {
      counts[String(entry.rating) as "1" | "2" | "3"] += 1;
    }
    return counts;
  };

  const context: DemoContext = {
    operator: options.operator !== false,
    delayMs,
    publish,
    nextId,
    now,
    sessions,
    turns,
    sessionOf,
    sessionView,
    timelineTurns,
  };
  const files = createFiles(context);
  const memory = createMemory(context);
  queue = createQueue(context, {
    running: (sessionId) => [...turns.values()].find((candidate) => candidate.sessionId === sessionId && !candidate.ended),
    begin: (session, timelineId, text, settings, command) => {
      const turn = newTurn(session, timelineId, text, settings, command);
      if (/assign|delegate|subagent/i.test(text)) {
        assign(session, turn, text);
      }
      return turn;
    },
  });

  const CREW = [
    { task: "Remove the 38 older orphan folders", command: "rm -rf ./work/orphans-*", agoMs: 555_000, tokens: 47_100, answer: "Removed 38 orphan folders under work/ (the 3 newest were kept).\n\nNothing else changed." },
    { task: "Merge feature/golden-subagents by hand", command: "git merge --no-ff feature/golden-subagents", agoMs: 372_000, tokens: 82_800, answer: "Merged feature/golden-subagents into main with one conflict in docs/APP.md, resolved by keeping both sections." },
    { task: "Check the release notes for the subagent rows", command: "grep -n \"subagent\" CHANGELOG.md", agoMs: 120_000, tokens: 53_000, answer: "The release notes name the subagent rows once, under Unreleased." },
  ];

  const assign = (lead: DemoSession, leadTurn: DemoTurn, text: string): void => {
    const start = (parent: DemoSession, agentRef: string, title: string, task: string, script?: { script: DemoScript; agoMs: number }): DemoSession => {
      const id = nextId("session");
      const timelineId = nextId("timeline");
      const stamp = now();
      const child: DemoSession = { id, title, agentRef, labels: {}, state: "active", timelines: [timelineId], activeTimelineId: timelineId, parentSessionId: parent.id, forkedFromSessionId: null, forkedFromTurnId: null, createdAt: stamp, updatedAt: stamp, activity: (counter += 1) };
      sessions.set(id, child);
      context.inheritSessionBinding?.(id, parent.id);
      created(child);
      const job: DemoJob = { id: nextId("job"), sessionId: parent.id, turnId: leadTurn.id, callId: nextId("call"), childSessionId: id, state: "running", startedAt: stamp, finishedAt: null };
      jobs.set(job.id, job);
      publish(EventType.JobStarted, parent.id, jobData(job));
      publish(EventType.AssignmentStarted, parent.id, assignmentData(job));
      const childTurn = newTurn(child, timelineId, task);
      if (script !== undefined) {
        childTurn.scripted = script.script;
        childTurn.createdAt = new Date(Date.parse(childTurn.createdAt) - script.agoMs).toISOString();
        job.startedAt = childTurn.createdAt;
      }
      if (parent.id === lead.id) {
        const handle = `Started job ${job.id} for ${agentRef}. Its session is ${id}. It runs in the background and its result will arrive later in this conversation. Carry on with other work, or tell the person it is running.`;
        leadTurn.assignments.push({ callId: job.callId, toolUseId: nextId("toolu"), name: agentRef, input: { task }, state: "succeeded", output: handle, deniedBy: null });
      }
      return child;
    };
    if (/\bcrew\b/i.test(text)) {
      const hold = /\bhold\b/i.test(text);
      const fail = /\bfail\b/i.test(text);
      CREW.forEach((one, at) => start(lead, "general-purpose", one.task, one.task, { agoMs: one.agoMs, script: { command: one.command, hold, fail: fail && at === CREW.length - 1, answer: one.answer, tokens: one.tokens } }));
      return;
    }
    if (!/swarm/i.test(text)) {
      start(lead, "researcher", `Subagent: ${text.slice(0, 30)}`, `Research for turn ${leadTurn.depth}: ${text}`);
      return;
    }
    start(lead, "researcher", "researcher: Survey the sources", "Survey the sources");
    start(lead, "writer", "writer: Draft the summary and approve the write", "Draft the summary and approve the write");
    const holder = start(lead, "analyst", "analyst: Check the figures, hold for the others", "Check the figures, hold for the others");
    start(lead, "fetcher", "fetcher: Fetch the data, fail on the timeout", "Fetch the data, fail on the timeout");
    start(holder, "verifier", "verifier: Verify one source", "Verify one source");
  };

  const versions = createVersions(context);
  const ui = createUi(publish);
  const notifications = createNotifications({ nextId, now, publish: (type, data) => publish(type, null, data) });
  const operations = createOperations(context);
  const commands = createCommands(context, { call: (method, params) => (raw as Record<string, (params: unknown) => unknown>)[method]!(params) }, versions);
  const catalogue = createAgents(versions);
  const sessionAgents = createSessionAgents(context, catalogue);
  const projects = createProjects(context);
  const issuesDemo = createIssues(context, projects);
  const projectOrchestrators = new Map<string, string>();
  const terminals = createTerminals(context);
  const speech = createSpeech(context);

  const market = createMarketplace(context, SKILLS, commands.userSkills).script;
  const raw: Script = {
    ...createLabels(context, issuesDemo, projects),
    ...createAutomation(context, publish),
    ...files.script,
    ...commands.script,
    ...market,
    "marketplace.set_enabled": (params) => (params.ref.endsWith("@community") ? (commands.setCommunityEnabled(params) as never) : (market["marketplace.set_enabled"] as (params: unknown) => never)(params)),
    ...ui.script,
    ...notifications.script,
    "notifications.answer_self_edit": (params) => {
      publish(EventType.SelfEditApprovalAnswered, null, { approval_id: params.approvalId, decision: params.decision });
      return { ok: true };
    },
    ...createHistorySearch(context, files),
    ...memory.script,
    ...operations.script,
    ...createAdmin(context, files, operations),
    "usage.accounts": () => ({ accounts: [
      { id: UsageAccountId.Codex, name: "Codex", checkedAt: new Date().toISOString(), state: AccountUsageKind.Limits, plan: "ProLite", windows: [{ label: "5h", usedPercent: 12, resetsAt: new Date(Date.now() + 2 * 3_600_000).toISOString() }, { label: "7d", usedPercent: 3, resetsAt: new Date(Date.now() + 95 * 3_600_000).toISOString() }] },
      { id: UsageAccountId.DeepSeek, name: "DeepSeek", checkedAt: new Date().toISOString(), state: AccountUsageKind.Balance, balances: [{ currency: "USD", remaining: "76.44", label: "Balance" }], spent: null, note: null },
      { id: UsageAccountId.OpenRouter, name: "OpenRouter", checkedAt: new Date().toISOString(), state: AccountUsageKind.Balance, balances: [{ currency: "USD", remaining: "24.50", label: "Account balance" }], spent: "5.50", note: null },
    ] }),
    ...createMcp(context, versions),
    ...versions.script,
    ...createModelCatalogue().script,
    ...createTokens().script,
    ...catalogue,
    ...sessionAgents.script,
    ...createFolders(context),
    ...projects.script,
    ...createBranchChanges(context),
    ...createGit(context),
    ...createPullRequests(context),
    ...createForgeIssues(context),
    ...createFileTree((projectId) => {
      const detail = (projects.script["projects.get"] as (input: { projectId: string }) => { rootPath: string; repos: { name: string; path: string }[] })({ projectId });
      return { root: detail.rootPath, repos: detail.repos };
    }, (sessionId) => context.taskFolderOf?.(sessionId), (sessionId, turnId) => {
      sessionOf(sessionId);
      turnOf(sessionId, turnId);
      const projectOf = projects.script["sessions.project.get"] as (input: { sessionId: string }) => { project: { id: string } | null };
      return projectOf({ sessionId }).project?.id;
    }),
    "projects.summaries": () => {
      const list = projects.script["projects.list"] as () => { items: { id: string }[] };
      const detail = projects.script["projects.get"] as (input: { projectId: string }) => { repos: { name: string; path: string; kind: string }[] };
      return {
        items: list().items.map(({ id }) => {
          const ids = context.sessionsOfProject?.(id) ?? new Set<string>();
          const chats = [...sessions.values()].filter((session) => ids.has(session.id) && session.parentSessionId === null);
          const last = chats.map((session) => session.updatedAt).sort().pop() ?? null;
          return { projectId: id, repos: detail({ projectId: id }).repos.map(({ name, path, kind }) => ({ name, path, kind })), sessionCount: chats.length, openSessionCount: chats.filter((session) => session.state !== "closed").length, lastActiveAt: last };
        }),
        nextCursor: null,
      };
    },
    "sessions.activity": () => ({ items: demoActivity(context, [...jobs.values()].filter((job) => job.state === "running").map((job) => job.sessionId)) }),
    "projects.orchestrator.ensure": (params) => {
      const get = projects.script["projects.get"] as (input: { projectId: string }) => { id: string };
      const projectId = get({ projectId: params.projectId as string }).id;
      const ids = context.sessionsOfProject?.(projectId) ?? new Set<string>();
      for (const id of ids) {
        const session = sessions.get(id);
        if (session?.state === "active" && session.parentSessionId === null && [DEFAULT_PROJECT_AGENT, LEGACY_PROJECT_AGENT].some((agentId) => sessionAgents.active(id)?.agentId === agentId)) return { session: sessionView(session), created: false };
      }
      const previous = projectOrchestrators.get(projectId);
      if (previous !== undefined && sessions.has(previous)) throw fail(AiErrorCode.ProjectConflict, "The previous project Orchestrator changed; restore it before retrying setup.");
      const create = raw["sessions.create"] as (input: Record<string, unknown>) => { session: { id: string } };
      const made = create({ project: projectId, agent: DEFAULT_PROJECT_AGENT, title: "Orchestrator" });
      projectOrchestrators.set(projectId, made.session.id);
      return { session: made.session, created: true };
    },
    ...issuesDemo.script,
    ...(options.terminals === false ? {} : terminals.script),
    ...speech.script,
    ...createWebhooks(context),
    ...createHarnesses({ openTerminal: () => (terminals.script["terminals.create"] as (p: unknown) => { id: string })({ cols: 80, rows: 24, title: "sign in" }), publish }),
    ...createPrompts(versions),
    ...createSystemPrompt(),
    ...createTraces(context),
    ...Object.fromEntries(
      Object.entries(queue.script).map(([name, handler]) => [
        name,
        typeof handler !== "function" || name === "turns.queue.list"
          ? handler
          : (params: Record<string, unknown>, request: never) => {
              const answer = (handler as (params: Record<string, unknown>, request: never) => unknown)(params, request);
              const session = typeof params.sessionId === "string" ? sessions.get(params.sessionId) : undefined;
              if (session !== undefined) {
                touch(session);
              }
              return answer;
            },
      ]),
    ),
    "meta.health": { status: "ok", version: "demo", build_id: "demo" },
    "meta.info": {
      protocol: { min: 1, max: 1 },
      serverVersion: "demo",
      buildId: "demo",
      features: { embedding: "none", files: "none", extractors: "none", searchModes: [], trace: false, feed: false, terminals: options.terminals !== false, ...(options.eventTypes === null ? {} : { eventTypes: options.eventTypes ?? Object.values(EventType).filter((type) => type !== EventType.SessionQuestionAsked && type !== EventType.SessionApprovalAsked) }) },
      describe: { storage: "memory", concurrentUnits: false, embedding: "none", tenant: "demo", files: "none", extractors: "none", loops: [] },
      doctor: { warnings: [], missing: [] },
    },
    "meta.whoami": { caller: { id: "demo-user", name: "Demo user", kind: "user" }, tenant: "demo" },
    "models.list": () => ({
      items: [...MODELS, { address: DEMO_EMBEDDING_ADDRESS, providerId: "demo", modelId: "embed", name: "Demo Embed", enabled: true, outputModalities: ["embeddings"] } satisfies DemoModel].map(({ lab, reasoning, outputModalities, ...model }) => ({
        ...model,
        key: null,
        lab: lab ?? null,
        labModel: null,
        capabilities: {
          tools: true,
          files: model.modelId === "careful",
          ...(outputModalities === undefined ? {} : { output: { modalities: outputModalities } }),
          input: {
            maxTokens: 200_000,
            reasoning: { mandatory: reasoning?.mandatory ?? false, defaultEnabled: reasoning?.defaultEffort !== undefined && reasoning.defaultEffort !== "off", supportedEfforts: reasoning?.efforts ?? [], ...(reasoning?.defaultEffort === undefined ? {} : { defaultEffort: reasoning.defaultEffort }) },
          },
        },
        pricing: { ...(DEMO_PRICES[model.address] ?? DEMO_PRICES["demo:careful"]), overrides: [] },
        discount: null,
        deprecated: false,
        decision: model.modelId === "careful" ? "structured" : "plain",
      })),
      nextCursor: null,
    }),
    "sessions.create": (params) => {
      const selectedAgent = params.agent ?? ((params.sessionType === undefined || params.sessionType === "chat") && (params.labels as Record<string, unknown> | undefined)?.["council"] !== "true" ? DEFAULT_PROJECT_AGENT : undefined);
      const agent = selectedAgent === undefined ? null : sessionAgents.resolve(selectedAgent);
      const known = params.sessionId === undefined ? undefined : sessions.get(params.sessionId);
      if (known !== undefined) {
        return { session: sessionView(known), timeline: timelineView(known, known.activeTimelineId), created: false };
      }
      const id = params.sessionId ?? nextId("session");
      context.bindSession?.(id, params.project, params.workspace);
      const timelineId = nextId("timeline");
      const stamp = now();
      const session: DemoSession = {
        id,
        title: params.title ?? null,
        agentRef: params.agentRef ?? "default",
        sessionType: params.sessionType,
        labels: { ...params.labels },
        state: "active",
        timelines: [timelineId],
        activeTimelineId: timelineId,
        parentSessionId: null,
        forkedFromSessionId: null,
        forkedFromTurnId: null,
        createdAt: stamp,
        updatedAt: stamp,
        activity: (counter += 1),
      };
      sessions.set(id, session);
      if (agent !== null) {
        sessionAgents.add(id, agent);
      }
      created(session);
      return { session: sessionView(session), timeline: timelineView(session, timelineId), created: true };
    },
    "sessions.list": (params) => ({
      items: [...sessions.values()].filter((session) => params.state === undefined || session.state === params.state).filter((session) => params.projectId === undefined || context.sessionsOfProject?.(params.projectId).has(session.id) === true).filter((session) => params.noProject !== true || context.isProjectBound?.(session.id) !== true)
      .filter((session) => params.topLevel !== true || session.parentSessionId === null || session.parentSessionId === undefined).sort((a, b) => b.activity - a.activity).map((session) => ({ ...sessionView(session), lastUserRequestAt: session.parentSessionId === null ? session.lastUserRequestAt ?? null : null })),
      nextCursor: null,
    }),
    "sessions.get": (params) => {
      const session = sessionOf(params.sessionId);
      const list = timelineTurns(session.id, session.activeTimelineId);
      const head = list[list.length - 1];
      return { session: sessionView(session), head: head === undefined ? null : turnView(head), turnCount: list.length };
    },
    "sessions.update": (params) => {
      const session = sessionOf(params.sessionId);
      if (params.title !== undefined) {
        session.title = params.title;
      }
      if (params.state !== undefined) {
        session.state = params.state;
      }
      if (params.activeTimelineId !== undefined) {
        session.activeTimelineId = params.activeTimelineId;
      }
      if (params.labels !== undefined) {
        session.labels = { ...params.labels };
      }
      touch(session);
      return { session: sessionView(session) };
    },
    "sessions.delete": (params) => {
      const gone = sessionOf(params.sessionId);
      sessions.delete(params.sessionId);
      for (const [id, turn] of turns) {
        if (turn.sessionId === params.sessionId) {
          turns.delete(id);
        }
      }
      publish(EventType.SessionDeleted, gone.id, sessionData(gone));
      return { deleted: true, forksDetached: 0 };
    },
    "sessions.timelines": (params) => {
      const session = sessionOf(params.sessionId);
      return { items: session.timelines.map((id) => timelineView(session, id)), activeTimelineId: session.activeTimelineId };
    },
    "sessions.transcript": (params) => {
      const session = sessionOf(params.sessionId);
      const timelineId = params.timelineId ?? session.activeTimelineId;
      const limit = params.limit ?? 20;
      if (params.order === "desc") {
        const below = timelineTurns(session.id, timelineId).filter((turn) => params.cursor === undefined || turn.depth < Number(params.cursor));
        const newest = below.slice(Math.max(0, below.length - limit));
        return { timeline: timelineView(session, timelineId), items: newest.map((turn) => tailedTurn(turn, params.tail)), nextCursor: below.length > newest.length ? String(newest[0]!.depth) : null };
      }
      const ahead = timelineTurns(session.id, timelineId).filter((turn) => turn.depth > Number(params.cursor ?? 0));
      const page = ahead.slice(0, limit);
      return { timeline: timelineView(session, timelineId), items: page.map((turn) => tailedTurn(turn, params.tail)), nextCursor: ahead.length > page.length ? String(page[page.length - 1]!.depth) : null };
    },
    "sessions.regenerate": (params) => regenerate(params.sessionId, params.turnId, null, params.timelineId, params.settings, { timelineId: params.newTimelineId, externalRef: params.externalRef }),
    "sessions.edit_and_regenerate": (params) => regenerate(params.sessionId, params.turnId, messageText(params.message), params.timelineId, params.settings, { timelineId: params.newTimelineId, externalRef: params.externalRef }),
    "sessions.branch_from_message": (params) => {
      const source = sessionOf(params.sessionId);
      const turn = [...turns.values()].find((candidate) => candidate.sessionId === source.id && candidate.answerMessageId === params.messageId);
      if (turn === undefined) {
        throw fail("message_not_found", `No message ${params.messageId}`);
      }
      const id = nextId("session");
      const timelineId = nextId("timeline");
      const stamp = now();
      const copy: DemoSession = { ...source, id, lastUserRequestAt: null, title: `Branch of ${source.title ?? "a session"}`, timelines: [timelineId], activeTimelineId: timelineId, forkedFromSessionId: source.id, forkedFromTurnId: turn.id, createdAt: stamp, updatedAt: stamp, activity: (counter += 1) };
      sessions.set(id, copy);
      context.copyBinding?.(source.id, id);
      const earlier = timelineTurns(source.id, turn.timelineId).filter((candidate) => candidate.depth <= turn.depth);
      for (const original of earlier) {
        const copied: DemoTurn = { ...original, id: `${original.id}-b${id}`, sessionId: id, timelineId, userMessageId: `${original.id}-b${id}-m1`, answerMessageId: original.answerMessageId === null ? null : `${original.id}-b${id}-m3`, feed: [], waiters: [], decision: null, copied: true, ...(original.id === turn.id ? { branchedFrom: { sessionId: source.id, timelineId: turn.timelineId, messageId: params.messageId } } : {}) };
        turns.set(copied.id, copied);
      }
      created(copy);
      return { session: sessionView(copy), timeline: timelineView(copy, timelineId), copiedTurns: earlier.length };
    },
    "turns.start": (params) => {
      const session = sessionOf(params.sessionId);
      if (session.state === "closed") {
        throw fail("session_state", "an archived session takes no new turn; restore it first");
      }
      context.assertTaskFolder?.(session.id);
      const typed = messageText(params.message);
      const knownKinds = new Set<string>(CONTEXT_REFERENCE_KINDS);
      const validRefs = (params.references ?? []).filter((reference) => knownKinds.has(reference.kind));
      const ignoredReferences = (params.references ?? []).filter((reference) => !knownKinds.has(reference.kind)).map((reference) => ({ kind: reference.kind as string, id: reference.id }));
      const typedPrompts = validRefs.filter((reference) => reference.kind === ContextReferenceKind.Prompt).map((reference) => reference.id);
      const typedSkills = validRefs.filter((reference) => reference.kind === ContextReferenceKind.Skill).map((reference) => reference.id);
      const scans = params.expandMentions === true;
      const withPrompts = scans || typedPrompts.length > 0 ? commands.expandPrompts(scans ? typed : "", typedPrompts) : "";
      const promptSuffix = scans ? withPrompts.slice(typed.length) : withPrompts;
      const baseWithPrompts = typed + promptSuffix;
      const withSkills = scans ? withSkillMentions(typed).slice(typed.length) : "";
      const mentionedSkills = scans ? new Set([...typed.matchAll(/(^|\s)\$([A-Za-z][A-Za-z0-9_-]*)/g)].map((found) => found[2])) : new Set<string>();
      const extraSkillInput = typedSkills.filter((id) => !mentionedSkills.has(id)).map((id) => `$${id}`).join(" ");
      const extraSkills = extraSkillInput === "" ? "" : withSkillMentions(extraSkillInput).slice(extraSkillInput.length);
      const text = baseWithPrompts + withSkills + extraSkills;
      const running = [...turns.values()].find((candidate) => candidate.sessionId === session.id && !candidate.ended);
      if (running !== undefined) {
        const added = queue.add(session, text, params.timelineId ?? session.activeTimelineId, params.settings, commandOf(params), fileParts(params.message));
        session.lastUserRequestAt = added.request.createdAt;
        touch(session);
        return { ...startResult(running, text, commandOf(params)), ignoredReferences, request: added.request, turn: null, queued: true, waitingOn: { turnId: running.id, state: running.state, since: running.createdAt, queueDepth: added.depth } };
      }
      const seen = params.externalRef === undefined ? undefined : [...turns.values()].find((candidate) => candidate.sessionId === session.id && candidate.externalRef === params.externalRef);
      if (seen !== undefined) return { ...startResult(seen, text, commandOf(params)), ignoredReferences, created: false };
      const turn = start(session, params.timelineId ?? session.activeTimelineId, text, params.settings, commandOf(params));
      session.lastUserRequestAt = turn.createdAt;
      if (validRefs.length > 0) turn.references = validRefs;
      if (params.externalRef !== undefined) turn.externalRef = params.externalRef;
      memory.extract(session, turn);
      if (/assign|delegate|subagent/i.test(text)) {
        assign(session, turn, text);
      }
      return { ...startResult(turn, text, commandOf(params)), ignoredReferences };
    },
    "turns.steer": (params, request) => {
      const running = [...turns.values()].find((candidate) => candidate.sessionId === params.sessionId && !candidate.ended);
      const out = (raw["turns.start"] as (params: unknown, request: unknown) => { request: { kind: string; disposition: string } })(params, request);
      // The same fall back as the server: no running turn, or one that takes no steer, is a normal send.
      if (running !== undefined && !/no.?steer/i.test(running.userText)) {
        out.request.kind = "steer";
        out.request.disposition = "inject";
      }
      return out;
    },
    "turns.list": (params) => {
      const session = sessionOf(params.sessionId);
      const timelineId = params.timelineId ?? session.activeTimelineId;
      return { timeline: timelineView(session, timelineId), items: timelineTurns(session.id, timelineId).map(turnView), nextCursor: null };
    },
    "turns.feedback.get": (params) => {
      turnOf(params.sessionId, params.turnId);
      const mine = ratings.get(ratingKey(params.turnId, params.messageId)) ?? null;
      return { myRating: mine?.rating ?? null, myComment: mine?.comment ?? null, mine: mine === null ? null : feedbackView(mine), tally: tally() };
    },
    "turns.feedback.rate": (params) => {
      const turn = turnOf(params.sessionId, params.turnId);
      if (!turn.ended) {
        throw fail("turn_not_terminal", "The turn has not ended");
      }
      const key = ratingKey(params.turnId, params.messageId);
      const prev = ratings.get(key);
      const entry: Rating = {
        turnId: params.turnId,
        messageId: params.messageId ?? null,
        rating: params.rating,
        comment: params.comment === undefined ? (prev?.comment ?? null) : params.comment,
        preferredResponse: params.preferredResponse === undefined ? (prev?.preferredResponse ?? null) : params.preferredResponse,
        score: params.score === undefined ? (prev?.score ?? null) : params.score,
        flagged: params.flagged === undefined ? (prev?.flagged ?? false) : params.flagged,
      };
      const changed = prev === undefined
        || prev.rating !== entry.rating
        || prev.comment !== entry.comment
        || prev.preferredResponse !== entry.preferredResponse
        || prev.score !== entry.score
        || prev.flagged !== entry.flagged;
      ratings.set(key, entry);
      return { feedback: feedbackView(entry), changed, tally: tally() };
    },
    "turns.feedback.edit": (params) => {
      const key = ratingKey(params.turnId, params.messageId);
      const current = ratings.get(key);
      if (current === undefined) {
        throw fail("feedback_not_found", "There is no rating to edit");
      }
      const entry: Rating = {
        ...current,
        rating: params.rating ?? current.rating,
        comment: params.comment === undefined ? current.comment : params.comment,
        preferredResponse: params.preferredResponse === undefined ? current.preferredResponse : params.preferredResponse,
        score: params.score === undefined ? current.score : params.score,
        flagged: params.flagged === undefined ? current.flagged : params.flagged,
      };
      ratings.set(key, entry);
      return { feedback: feedbackView(entry), changed: true, tally: tally() };
    },
    "turns.feedback.remove": (params) => ({ removed: ratings.delete(ratingKey(params.turnId, params.messageId)), tally: tally() }),
    "turns.messages.list": (params) => messagePage(transcriptTurn(turnOf(params.sessionId, params.turnId)), params.beforeSequence, params.limit ?? 50),
    "turns.tool_results": (params) => {
      const turn = turnOf(params.sessionId, params.turnId);
      const wanted = new Set(params.toolUseIds);
      return { items: toolCallView(turn).filter((entry) => wanted.has(entry.toolUseId) && entry.call.result !== null).map((entry) => ({ toolUseId: entry.toolUseId, output: entry.call.result!.output, isError: entry.call.result!.isError })) };
    },
    "turns.get": (params) => transcriptTurn(turnOf(params.sessionId, params.turnId)),
    "turns.cancel": (params) => {
      const session = sessionOf(params.sessionId);
      const open = params.turnId === undefined ? [...turns.values()].reverse().find((turn) => turn.sessionId === session.id && !turn.ended) : turnOf(session.id, params.turnId);
      if (open === undefined || open.ended) {
        return { turn: open === undefined ? null : turnView(open), changed: false, cancelling: false };
      }
      open.canceled = true;
      open.decision?.(false);
      finish(open, "canceled");
      return { turn: turnView(open), changed: true, cancelling: false };
    },
    "events.read": async (params) => {
      const page = await demoBus.bus.read(params.types as string[], params.after ?? 0, params.limit ?? 100);
      return { events: page.events, floor: page.floor, head: page.head };
    },
    "approvals.waiting": () => ({ items: waitingItems(), nextCursor: null }),
    "approvals.list": (params) => ({
      items: waitingItems()
        .filter((item) => item.sessionId === params.sessionId)
        .map(approvalView),
      nextCursor: null,
    }),
    "approvals.inbox": () => ({
      items: waitingItems().map((item) => {
        const holder = claimOf(item.askId);
        return { ...approvalView(item), claimedBy: holder, claimExpiresAt: holder === null ? null : new Date(Date.now() + 300_000).toISOString() };
      }),
      nextCursor: null,
    }),
    "approvals.claim": (params) => {
      pendingItem(params.approvalId);
      claims.set(params.approvalId, "demo-user");
      return { approvalId: params.approvalId, claimedBy: "demo-user", expiresAt: new Date(Date.now() + 300_000).toISOString() };
    },
    "approvals.release": (params) => {
      pendingItem(params.approvalId);
      return { released: claims.delete(params.approvalId) };
    },
    "approvals.answer": (params) => {
      const turn = [...turns.values()].find((candidate) => candidate.sessionId === params.sessionId && candidate.askId === params.askId);
      if (turn === undefined) {
        throw fail(WireErrorCode.AskNotFound, `No pending ask ${params.askId}`);
      }
      if (params.approved === undefined) {
        throw fail("approval_needs_answer", "approved is required");
      }
      const ask = {
        id: params.askId,
        askId: params.askId,
        rootSessionId: turn.sessionId,
        raisedSessionId: turn.sessionId,
        raisedTurnId: turn.id,
        path: [turn.sessionId],
        tool: turn.tool?.name ?? "tool",
        input: turn.tool?.input ?? {},
        title: "",
        description: "",
        createdAt: now(),
        expiresAt: null,
        state: "answered",
      };
      const answer = { askId: params.askId, by: "demo-user", at: now(), outcome: "answered", approved: params.approved, reason: params.reason ?? "", duration: params.duration ?? null, replies: [] };
      turn.decision?.(params.approved);
      return { ask: { ...ask, answer, answeredBy: "demo-user", answeredAt: answer.at }, answer };
    },
  };

  const script = Object.fromEntries(
    Object.entries(raw).map(([method, entry]) => [
      method,
      typeof entry !== "function"
        ? entry
        : (params: unknown, request: unknown) => {
            const asAnswer = (error: unknown): Failure => {
              if (error instanceof Failure) {
                return error;
              }
              throw error;
            };
            try {
              const answer = (entry as (params: unknown, request: unknown) => unknown)(params, request);
              return answer instanceof Promise ? answer.catch(asAnswer) : answer;
            } catch (error) {
              return asAnswer(error);
            }
          },
    ]),
  ) as Script;

  const afterOf = (params: { after?: unknown }): string | undefined => (typeof params.after === "string" ? params.after : undefined);

  const streams: StreamScript = {
    ...(options.terminals === false ? {} : terminals.streams),
    ...speech.streams,
    "ui.watch": (params, request) => demoBus.watch([EventType.UiPluginChanged], afterOf(params), request.signal, (event) => ({ revision: event.data.revision })),
    "events.subscribe": (params, request) => demoBus.watch(params.types as string[], afterOf(params), request.signal, (event) => toWire(event) as unknown as Record<string, unknown>),
    "presence.watch": (params, request) => notifications.watchPresence(String(params.sessionId), request.signal),
    "sessions.watch": (params, request) =>
      demoBus.watch(["session.*", EventType.TurnStarted], afterOf(params), request.signal, (event) => {
        if (typeof params.sessionId === "string" && params.sessionId !== event.subject) {
          return null;
        }
        if (event.type === EventType.TurnStarted) {
          return { kind: "turn", change: "started", sessionId: event.subject, turnId: event.data["turn_id"] };
        }
        if (event.type === EventType.SessionDeleted) {
          return { change: "deleted", session: { id: event.subject } };
        }
        const session = sessions.get(event.subject ?? "");
        return session === undefined ? null : { change: event.type === EventType.SessionCreated ? "created" : "updated", session: sessionView(session) };
      }),
    "approvals.watch": (params, request) =>
      demoBus.watch(["approval.*"], afterOf(params), request.signal, (event) => {
        if (typeof params.sessionId === "string" && params.sessionId !== event.subject) {
          return null;
        }
        if (event.type === EventType.ApprovalSettled) {
          return { change: "settled", turnId: event.data.turn_id, askId: event.data.ask_id };
        }
        const item = waitingItems().find((one) => one.askId === event.data.ask_id);
        return item === undefined ? null : { change: "raised", approval: approvalView(item) };
      }),
    "jobs.watch": (params, request) =>
      demoBus.watch(["job.*"], afterOf(params), request.signal, (event) => {
        const job = jobs.get(String(event.data.job_id));
        return job === undefined || job.sessionId !== params.sessionId ? null : { change: event.type === EventType.JobStarted ? "started" : "settled", job: jobView(job) };
      }),
    "turns.follow": (params) => {
      const turn = turnOf(params.sessionId, params.turnId);
      const after = Number(params.after ?? "0");
      const failAfter = demoBus.takeFollowFailure();
      return (async function* follow() {
        let index = Number.isFinite(after) ? after : 0;
        let sent = 0;
        for (;;) {
          while (index < turn.feed.length) {
            if (failAfter !== null && sent >= failAfter) {
              throw dropped();
            }
            sent += 1;
            const line = turn.feed[index]!;
            index += 1;
            yield { cursor: String(index), event: line };
          }
          if (turn.ended && index >= turn.feed.length) {
            return;
          }
          await new Promise<void>((resolve) => turn.waiters.push(resolve));
        }
      })();
    },
  };

  const fake = createFakeLocal(script, streams, { validate: options.validate === true });
  createGitBranches(context).attach(fake.client);
  const ai = createDemoAi([...MODELS.map((model) => ({ id: model.address, name: model.name, outputModalities: ["text"] })), { id: DEMO_EMBEDDING_ADDRESS, name: "Demo Embed", outputModalities: ["embeddings"] }]);
  return Object.assign(fake, { ai, setUi: ui.setUi, setPlugins: ui.setPlugins, bus: demoBus.bus, faults: demoBus.faults, linkIssue: issuesDemo.link, notifications: { publish: notifications.publish, raise: notifications.raise }, queue: { hold: queue.hold, addInternal: queue.addInternal } });
}
