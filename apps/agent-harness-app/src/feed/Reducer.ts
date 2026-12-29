import { TURN_TRIGGERS, parseAssignmentResults } from "@agent-harness/client-sdk";
import type { MethodResult } from "@agent-harness/client-sdk";

import { OPERATIONS } from "@agent-harness/core/OperationContracts";
import { isFinishingNode } from "@agent-harness/protocol";
import { TextDeltaPhase } from "@agent-harness/core/ConversationContracts";
import { TextSourceKind, isHiddenTextSource } from "@agent-harness/protocol/TextSourceKind";
import { AiMessageSource, SUMMARY_FAILED_EXTENSION } from "@agent-harness/protocol/TranscriptMessages";
import { asArray, asDict, asString, pick } from "../lib/Json";
import type { Dict } from "../lib/Json";
import { FeedKind } from "./Kinds";
import { assistantRuns } from "./AssistantContent";
import { workBoundariesOf, withoutCapturedProgress } from "./WorkBoundaries";
import { TurnStage, isTerminal, stageOf } from "./TurnStage";
import { LiveTurnPhase, TURN_STATUS_COPY } from "./TurnStatus";
import { attachmentsOf, referencesOf } from "../features/attachments/MessageAttachments";
import type { MessageAttachment, UserMessageView } from "../features/attachments/MessageAttachments";


export type FeedLine = { readonly v?: number; readonly c?: string; readonly e: Dict };

export type ToolStatus = "pending" | "awaiting_approval" | "running" | "succeeded" | "failed" | "denied";

export type ToolView = {
  readonly callId: string;
  readonly toolUseId: string;
  readonly name: string;
  readonly input: Dict;
  readonly status: ToolStatus;
  readonly output: string | null;
  readonly isError: boolean;
  readonly askId?: string;
  readonly access?: string;
  readonly decidedBy?: string;
  readonly reason?: string;
  /** Set when `output` is only the start of the result (a lean read): the size of the whole output in bytes. */
  readonly outputBytes?: number;
  readonly launches?: readonly { readonly index: number; readonly jobId: string; readonly sessionId: string; readonly tool: string }[];
};

export type Part =
  | { readonly kind: "text"; readonly text: string }
  | { readonly kind: "reasoning"; readonly text: string }
  | { readonly kind: "tool"; readonly callId: string }
  /** A message that came in during the turn (a steer): in the turn only once it was applied, so always done. */
  | { readonly kind: "user"; readonly status: typeof PartStatus.Done; readonly message: UserMessageView }
  /** Subagent results: done when every result is, failed when one failed, stopped, ran out of budget or was lost. */
  | { readonly kind: "report"; readonly status: Settled; readonly results: readonly AssignmentResult[] }
  /** Skills loaded for the turn: failed when none could load and some name did not resolve or some tool was unavailable. */
  | { readonly kind: "skill"; readonly status: Settled; readonly load: SkillLoad | null; readonly checks: readonly SkillToolsCheck[] }
  | CompactionPart;

/** Why a compaction did not finish, when the feed or the stored turn says (a failed run through the feed does not). */
export type CompactionError = { readonly code: string; readonly message: string };

/** One compaction line, by status: each status holds only its own data. */
export type CompactionPart =
  | { readonly kind: "compaction"; readonly node: string | null; readonly status: typeof PartStatus.Running }
  | { readonly kind: "compaction"; readonly node: string | null; readonly status: typeof PartStatus.Done; readonly separator?: CompactedSeparator }
  | { readonly kind: "compaction"; readonly node: string | null; readonly status: typeof PartStatus.Failed; readonly error?: CompactionError };

type CompactedSeparator = Extract<TurnSeparator, { readonly kind: "compacted" }>;

/**
 * Where an event of a turn stands, the same four words for every kind of part that is an event (a tool call, a steer
 * message, a subagent report, a skill load, a compaction). `waiting` means it needs a person (an approval or a question).
 * Text and reasoning are not events and have none.
 */
export const PartStatus = { Running: "running", Waiting: "waiting", Done: "done", Failed: "failed" } as const;
export type PartStatus = (typeof PartStatus)[keyof typeof PartStatus];

/** What a status means for an event that is over by the time the turn shows it (it can only have worked or not). */
type Settled = typeof PartStatus.Done | typeof PartStatus.Failed;

const COMPACTION_OPERATION: string = OPERATIONS["compaction.context"].id;
const TURN_SUMMARY_OPERATION: string = OPERATIONS["summaries.turn"].id;

/** Pre-model and loop operations surfaced as `loopActivity` while running. */
const LOOP_OPERATION_ACTIVITY: Readonly<Record<string, string>> = {
  [OPERATIONS["catalogue.select"].id]: TURN_STATUS_COPY.selectingTools,
  [OPERATIONS["memory.recall"].id]: TURN_STATUS_COPY.recallingMemory,
  [OPERATIONS["compaction.context"].id]: TURN_STATUS_COPY.compactingContext,
};


const isPreWorkingPhase = (phase: LiveTurnPhase): boolean =>
  phase === LiveTurnPhase.CreatingSession || phase === LiveTurnPhase.PreparingRequest || phase === LiveTurnPhase.StartingAgent;

const advanceToWorking = (phase: LiveTurnPhase): LiveTurnPhase => (isPreWorkingPhase(phase) ? LiveTurnPhase.Working : phase);

/** Commentary text reads as Working, except late commentary after Finishing; any other phase reads as FinalAnswer. */
function phaseAfterTextDelta(current: LiveTurnPhase, wirePhase: unknown): LiveTurnPhase {
  if (wirePhase !== TextDeltaPhase.Commentary) return LiveTurnPhase.FinalAnswer;
  const base = advanceToWorking(current);
  return base === LiveTurnPhase.Finishing ? base : LiveTurnPhase.Working;
}

const compactionAt = (parts: readonly Part[], wanted: (part: CompactionPart) => boolean): number =>
  parts.findLastIndex((part) => part.kind === "compaction" && wanted(part));

const running = (node: string | null): CompactionPart => ({ kind: "compaction", node, status: PartStatus.Running });
const done = (node: string | null, separator?: CompactedSeparator): CompactionPart => ({ kind: "compaction", node, status: PartStatus.Done, separator });
const failed = (node: string | null, error?: CompactionError): CompactionPart => ({ kind: "compaction", node, status: PartStatus.Failed, error });

/** The compaction part at `at`, turned into `next(part)`. */
function turnCompaction(parts: readonly Part[], at: number, next: (part: CompactionPart) => CompactionPart): readonly Part[] {
  return parts.map((part, index) => (index === at && part.kind === "compaction" ? next(part) : part));
}

/** The stored record of a failed summary names the reason; it goes on the row that waits for one. */
function withSummaryFailure(state: LiveTurn, message: Record<string, unknown>): LiveTurn {
  const record = asArray(message["content"]).map(asDict).find((part) => part["type"] === SUMMARY_FAILED_EXTENSION);
  if (record === undefined) return state;
  const error = { code: asString(record["code"]), message: asString(record["message"]) };
  const at = compactionAt(state.parts, (part) => part.status === PartStatus.Running || (part.status === PartStatus.Failed && part.error === undefined));
  return { ...state, parts: at < 0 ? [...state.parts, failed(null, error)] : turnCompaction(state.parts, at, (part) => failed(part.node, error)) };
}

function endCompactions(state: LiveTurn): LiveTurn {
  return state.parts.some((part) => part.kind === "compaction" && part.status === PartStatus.Running)
    ? { ...state, parts: state.parts.map((part) => (part.kind === "compaction" && part.status === PartStatus.Running ? failed(part.node) : part)) }
    : state;
}

/** A compaction that failed arrives as its own wire separator (`compaction_failed`); the reader turns it into a compaction part, so it never stays in a view's separators. */
export type FailedCompactionSeparator = Extract<MethodResult<"sessions.transcript">["items"][number]["separators"][number], { readonly kind: "compaction_failed" }>;
export type TurnSeparator = Exclude<MethodResult<"sessions.transcript">["items"][number]["separators"][number], FailedCompactionSeparator> | WorkspaceSeparator;

export const WorkspaceSeparatorKind = { FolderAdded: "folder_added", BranchChanged: "branch_changed" } as const;
export type WorkspaceSeparator =
  | { readonly kind: typeof WorkspaceSeparatorKind.FolderAdded; readonly path: string; readonly branch: string | null }
  | { readonly kind: typeof WorkspaceSeparatorKind.BranchChanged; readonly path: string; readonly from: string | null; readonly to: string | null };

export type Usage = { readonly inputTokens: number; readonly outputTokens: number; readonly cacheReadTokens?: number; readonly cacheWriteTokens?: number; readonly costUsd: string | null };

export function inlineParts(message: UserMessageView, results: readonly AssignmentResult[]): Part[] {
  return [
    ...(message.text === "" && message.attachments.length === 0 ? [] : [{ kind: "user" as const, status: PartStatus.Done, message }]),
    ...(results.length === 0 ? [] : [{ kind: "report" as const, status: reportStatus(results), results }]),
  ];
}

export const reportStatus = (results: readonly AssignmentResult[]): Settled => (results.every((result) => result.status === "done") ? PartStatus.Done : PartStatus.Failed);

export function skillStatus(load: SkillLoad | null, checks: readonly SkillToolsCheck[]): Settled {
  const loaded = (load?.skills.length ?? 0) + checks.reduce((sum, check) => sum + check.loaded.length, 0);
  const missed = (load?.unresolved.length ?? 0) + checks.reduce((sum, check) => sum + check.unavailable.length, 0);
  return loaded === 0 && missed > 0 ? PartStatus.Failed : PartStatus.Done;
}

const TOOL_PART_STATUS = {
  pending: PartStatus.Running,
  running: PartStatus.Running,
  awaiting_approval: PartStatus.Waiting,
  succeeded: PartStatus.Done,
  failed: PartStatus.Failed,
  denied: PartStatus.Failed,
} as const satisfies Record<ToolStatus, PartStatus>;

/** The status of a part that is an event; null for text and reasoning. A tool's own status stays on its `ToolView`; this maps it. */
export function partStatus(part: Part, tools: Readonly<Record<string, ToolView>>): PartStatus | null {
  switch (part.kind) {
    case "text":
    case "reasoning":
      return null;
    case "tool":
      return TOOL_PART_STATUS[tools[part.callId]?.status ?? "pending"];
    case "user":
    case "report":
    case "skill":
    case "compaction":
      return part.status;
  }
}

export type AssignmentResult = ReturnType<typeof parseAssignmentResults>["results"][number];

/** Follow-ups use their own turn ID, even when they come from the same child. */
export function newReports(known: readonly AssignmentResult[], incoming: readonly AssignmentResult[]): AssignmentResult[] {
  if (incoming.length === 0) return [];
  const seen = new Set(known.map(report => report.job_id));
  return incoming.filter(report => {
    if (seen.has(report.job_id)) return false;
    seen.add(report.job_id);
    return true;
  });
}

export const JOB_RESULT_TRIGGER = TURN_TRIGGERS[0];

export type SkillLoad = {
  readonly skills: readonly { readonly name: string; readonly size: number }[];
  readonly unresolved: readonly string[];
  readonly tools: readonly string[];
};

export type SkillToolWhyName = "denied" | "disabled" | "missing" | "deferred_refused";

export type SkillToolsCheck = {
  readonly skill: string;
  readonly loaded: readonly string[];
  readonly unavailable: readonly { readonly name: string; readonly why: SkillToolWhyName }[];
};

export type LiveTurn = {
  readonly turnId: string | null;
  readonly userText: string;
  readonly userMessages: readonly UserMessageView[];
  readonly attachments: readonly MessageAttachment[];
  readonly userSeen: boolean;
  readonly workBoundaryIds: readonly string[];
  readonly capturedProgress: readonly Dict[];
  readonly trigger: string | null;
  readonly jobId: string | null;
  readonly assignmentResults: readonly AssignmentResult[];
  readonly parts: readonly Part[];
  readonly tools: Readonly<Record<string, ToolView>>;
  readonly textBlocks: Readonly<Record<number, string>>;
  readonly reasoning: string;
  readonly state: TurnStage | null;
  readonly phase: LiveTurnPhase;
  readonly loopActivity: string | null;
  readonly ended: boolean;
  readonly error: string | null;
  readonly retrying: string | null;
  readonly usage: Usage | null;
  readonly model: string | null;
  readonly harness: string | null;
  readonly gap: boolean;
  readonly separators: readonly TurnSeparator[];
  readonly startedAt: number | null;
  readonly partTimes: readonly (number | null)[];
  readonly endedAt: number | null;
  readonly lastSeq: number;
};

export const emptyLiveTurn = (userText = "", turnId: string | null = null, phase: LiveTurnPhase = LiveTurnPhase.StartingAgent): LiveTurn => ({
  turnId,
  userText,
  userMessages: userText === "" ? [] : [{ messageId: null, text: userText, attachments: [] }],
  attachments: [],
  userSeen: false,
  workBoundaryIds: [],
  capturedProgress: [],
  trigger: null,
  jobId: null,
  assignmentResults: [],
  parts: [],
  tools: {},
  textBlocks: {},
  reasoning: "",
  state: null,
  phase,
  loopActivity: null,
  ended: false,
  error: null,
  retrying: null,
  usage: null,
  model: null,
  harness: null,
  gap: false,
  separators: [],
  startedAt: null,
  partTimes: [],
  endedAt: null,
  lastSeq: 0,
});

const TOOL_STATUS: Readonly<Record<string, ToolStatus>> = {
  pending: "pending",
  awaiting_reply: "awaiting_approval",
  replied: "running",
  running: "running",
  succeeded: "succeeded",
  failed: "failed",
  denied: "denied",
  canceled: "failed",
};

export const toolStatusOf = (state: unknown, fallback: ToolStatus = "pending"): ToolStatus => TOOL_STATUS[asString(state)] ?? fallback;

export function readResult(result: unknown): { output: string; isError: boolean } | null {
  const dict = asDict(result);
  if (!("output" in dict)) {
    return null;
  }
  const output = dict["output"];
  return { output: typeof output === "string" ? output : JSON.stringify(output), isError: pick(dict, "isError", "is_error") === true };
}

const toolFromCall = (call: Dict, previous: ToolView | undefined, fallback: ToolStatus): ToolView => {
  const result = readResult(call["result"]);
  const error = asDict(call["error"]);
  const status = "state" in call ? toolStatusOf(call["state"], previous?.status ?? fallback) : (previous?.status ?? fallback);
  return {
    callId: asString(call["callId"], previous?.callId ?? ""),
    toolUseId: asString(call["toolUseId"], previous?.toolUseId ?? ""),
    name: asString(call["name"], previous?.name ?? "tool"),
    input: "input" in call ? asDict(call["input"]) : (previous?.input ?? {}),
    status,
    output: result?.output ?? (Object.keys(error).length > 0 ? asString(error["message"], JSON.stringify(error)) : (previous?.output ?? null)),
    isError: result?.isError ?? (status === "failed" || status === "denied" ? true : (previous?.isError ?? false)),
    askId: previous?.askId,
    access: previous?.access,
    decidedBy: asString(call["decidedBy"], previous?.decidedBy ?? "") || undefined,
    reason: previous?.reason,
  };
};

/** No tool can still be active once the turn's feed has settled terminally. */
export function settledTools(tools: Readonly<Record<string, ToolView>>): Readonly<Record<string, ToolView>> {
  return Object.fromEntries(Object.entries(tools).map(([id, tool]) => [id, tool.status === "pending" || tool.status === "running" || tool.status === "awaiting_approval" ? { ...tool, status: "failed" as const, isError: true } : tool]));
}

const withTool = (state: LiveTurn, call: Dict, fallback: ToolStatus, extra: Partial<ToolView> = {}): LiveTurn => {
  const callId = asString(call["callId"]);
  if (callId === "") {
    return state;
  }
  const useId = asString(call["toolUseId"]);
  const priorId = callId in state.tools ? callId : useId === "" ? undefined : Object.keys(state.tools).find((id) => state.tools[id]?.toolUseId === useId);
  const merged = { ...toolFromCall(call, priorId === undefined ? undefined : state.tools[priorId], fallback), ...extra };
  const tools = { ...state.tools, [callId]: merged };
  if (priorId !== undefined && priorId !== callId) delete tools[priorId];
  const parts: readonly Part[] = priorId === undefined ? [...state.parts, { kind: "tool", callId }]
    : priorId === callId ? state.parts : state.parts.map((part) => part.kind === "tool" && part.callId === priorId ? { ...part, callId } : part);
  return { ...state, tools, parts };
};

export const reasoningOf = (message: Dict): string =>
  asArray(message["content"])
    .map(asDict)
    .filter((part) => part["kind"] === "reasoning")
    .map((part) => asString(part["text"]))
    .filter((text) => text !== "")
    .join("\n\n");

const sourceKindOf = (part: Dict): string | undefined => (part["kind"] === "text" ? (asDict(part["source"])["kind"] as string | undefined) : undefined);

export const isHiddenContextPart = (part: Dict): boolean => isHiddenTextSource(sourceKindOf(part));

export const skillsOf = (message: Dict): string[] =>
  asArray(message["content"])
    .map(asDict)
    .filter((part) => sourceKindOf(part) === TextSourceKind.Skill)
    .map((part) => asString(asDict(part["source"])["name"]))
    .filter((name) => name !== "");

export const promptsOf = (message: Dict): string[] =>
  asArray(message["content"])
    .map(asDict)
    .filter((part) => sourceKindOf(part) === TextSourceKind.Prompt)
    .map((part) => asString(asDict(part["source"])["name"]))
    .filter((name) => name !== "");

const TEXT_BLOCK_SEPARATOR = "\n\n";

export const streamingTextOf = (state: LiveTurn): string => Object.values(state.textBlocks).join(TEXT_BLOCK_SEPARATOR);

export const textOf = (message: Dict): string =>
  asArray(message["content"])
    .map(asDict)
    .filter((part, index, parts) => {
      const note =
        message["role"] === "user" &&
        index < parts.length - 1 &&
        parts.slice(0, index + 1).every((lead) => {
          const text = asString(lead["text"]);
          return lead["kind"] === "text" && text.startsWith('<note name="') && text.endsWith("</note>");
        });
      return part["kind"] === "text" && !note && !isHiddenContextPart(part);
    })
    .map((part) => asString(part["text"]))
    .filter((text) => text !== "")
    .join(message["role"] === "assistant" ? TEXT_BLOCK_SEPARATOR : "");

const errorText = (error: unknown): string => asString(asDict(error)["message"], typeof error === "string" ? error : "");

export function reduceFeed(state: LiveTurn, line: FeedLine): LiveTurn {
  const event = asDict(line.e);
  const seq = typeof event["seq"] === "number" ? event["seq"] : null;
  const kind = asString(event["kind"]);
  if (seq !== null && seq <= state.lastSeq && kind !== FeedKind.feedEnd) {
    return state;
  }
  const next = withClock(reduceKind(state, kind, event), kind, event);
  return seq === null ? next : { ...next, lastSeq: Math.max(seq, state.lastSeq) };
}

/** Each part keeps the time of the event that added it; work sections use it for their own length. */
function stampParts(state: LiveTurn, at: number | null): LiveTurn {
  const missing = state.parts.length - state.partTimes.length;
  return missing <= 0 ? state : { ...state, partTimes: [...state.partTimes, ...Array<number | null>(missing).fill(at)] };
}

function withClock(state: LiveTurn, kind: string, event: Dict): LiveTurn {
  const at = typeof event["at"] === "string" ? Date.parse(event["at"]) : Number.NaN;
  const stamped = stampParts(state, Number.isNaN(at) ? null : at);
  if (Number.isNaN(at)) return stamped;
  state = stamped;
  const ends = kind === FeedKind.turnEnded || kind === FeedKind.feedEnd;
  return { ...state, startedAt: state.startedAt ?? at, endedAt: ends ? (state.endedAt ?? at) : state.endedAt };
}

function endStage(state: LiveTurn, event: Dict): TurnStage {
  const stage = stageOf(asString(event["state"]));
  if (stage !== TurnStage.Unknown) return stage;
  return state.state !== null && isTerminal(state.state) ? state.state : TurnStage.FinalAnswer;
}

function reduceKind(state: LiveTurn, kind: string, event: Dict): LiveTurn {
  const turnId = typeof event["turnId"] === "string" ? event["turnId"] : state.turnId;
  switch (kind) {
    case FeedKind.turnClaimed:
      return {
        ...state,
        turnId,
        state: state.state ?? TurnStage.Running,
        phase: isPreWorkingPhase(state.phase) ? LiveTurnPhase.StartingAgent : state.phase,
      };
    case FeedKind.turnPrepared: {
      const model = asString(event["model"]);
      const harness = asString(event["harness"]);
      return {
        ...state,
        turnId,
        state: state.state ?? TurnStage.Running,
        phase: LiveTurnPhase.Working,
        model: model !== "" ? model : state.model,
        harness: harness !== "" ? harness : state.harness,
      };
    }
    case FeedKind.turnStarted:
      return { ...state, turnId, state: TurnStage.Running, phase: LiveTurnPhase.Working, retrying: null };
    case FeedKind.turnResumed:
      return { ...state, turnId, state: TurnStage.Running, phase: LiveTurnPhase.Working, retrying: null };
    case FeedKind.turnSuspended: {
      const asks = Object.values(state.tools).some((tool) => tool.status === "awaiting_approval");
      return { ...state, state: asks ? TurnStage.AwaitingApproval : TurnStage.AwaitingInput, loopActivity: null };
    }
    case FeedKind.contextBuilding:
    case FeedKind.contextBuilt:
      return { ...state, turnId, phase: LiveTurnPhase.Working, loopActivity: null };
    case FeedKind.graphEntered: {
      const node = asString(event["node"]);
      if (isFinishingNode(node)) return { ...state, turnId, phase: LiveTurnPhase.Finishing, loopActivity: null };
      if (node === "generate" && state.phase === LiveTurnPhase.Finishing) return { ...state, turnId, phase: LiveTurnPhase.Working, loopActivity: null };
      return isPreWorkingPhase(state.phase) ? { ...state, turnId, phase: LiveTurnPhase.Working } : state;
    }
    case FeedKind.graphRouted: {
      const toNode = asString(event["toNode"]);
      if (isFinishingNode(toNode)) return { ...state, turnId, phase: LiveTurnPhase.Finishing, loopActivity: null };
      if (asString(event["label"]) === "final answer" || typeof event["ends"] === "string") {
        return state.phase === LiveTurnPhase.Finishing ? state : { ...state, turnId, phase: LiveTurnPhase.FinalAnswer, loopActivity: null };
      }
      return state;
    }
    case FeedKind.messageAppended: {
      let message = asDict(event["message"]);
      if (pick(event, "producedBy", "produced_by") === AiMessageSource.Summary) return state;
      const boundaries = workBoundariesOf(message);
      if (boundaries.length > 0) {
        let next = state;
        for (const boundary of boundaries) {
          const id = asString(boundary.message.id);
          if (next.workBoundaryIds.includes(id)) continue;
          const captured = next.capturedProgress;
          if (boundary.progress !== null) {
            next = reduceKind({ ...next, reasoning: "", capturedProgress: [] }, FeedKind.messageAppended, { message: boundary.progress });
          }
          next = reduceKind(next, FeedKind.messageAppended, { message: boundary.message, producedBy: AiMessageSource.Steer });
          next = { ...next, workBoundaryIds: [...next.workBoundaryIds, id], capturedProgress: boundary.progress === null ? captured : [...captured, boundary.progress] };
        }
        return { ...next, phase: LiveTurnPhase.Working, loopActivity: null };
      }
      if (message.role === "user" && state.workBoundaryIds.includes(asString(message.id))) return state;
      if (message.role === "assistant") message = withoutCapturedProgress(message, state.capturedProgress);
      if (message["role"] === "step") return withSummaryFailure(state, message);
      const text = textOf(message);
      if (message["role"] === "user") {
        const { results: incoming, rest } = parseAssignmentResults(text);
        const results = newReports(state.assignmentResults, incoming);
        const steered = pick(event, "producedBy", "produced_by") === AiMessageSource.Steer;
        const first = !state.userSeen && !steered;
        const earlier = !state.userSeen && steered && state.userMessages.length === 0 ? [{ messageId: null, text: state.userText, attachments: [] }] : state.userMessages;
        const said = {
          messageId: asString(message.id) || null,
          text: rest,
          attachments: attachmentsOf(message),
          skills: skillsOf(message),
          prompts: promptsOf(message),
          references: referencesOf(message),
        };
        const started = first && results.length > 0 && rest === "";
        return {
          ...state,
          turnId,
          userSeen: true,
          userText: first ? rest : state.userText,
          userMessages: [...(first ? [] : earlier), said],
          parts: first ? state.parts : [...state.parts, ...inlineParts(said, results)],
          trigger: started ? JOB_RESULT_TRIGGER : state.trigger,
          jobId: started ? (results[0]?.job_id ?? null) : state.jobId,
          assignmentResults: results.length === 0 ? state.assignmentResults : [...state.assignmentResults, ...results],
        };
      }
      if (message["role"] === "assistant") {
        let next: LiveTurn = { ...state, turnId, capturedProgress: state.capturedProgress.filter((one) => asString(one.id) !== asString(message.id)), textBlocks: {}, reasoning: "", attachments: [...state.attachments, ...attachmentsOf(message)] };
        if (reasoningOf(message) === "" && state.reasoning !== "") next = { ...next, parts: [...next.parts, { kind: "reasoning", text: state.reasoning }] };
        for (const run of assistantRuns(message)) {
          const thought = reasoningOf(run), said = textOf(run);
          if (thought !== "") next = { ...next, parts: [...next.parts, { kind: "reasoning", text: thought }] };
          if (said !== "") next = { ...next, parts: [...next.parts, { kind: "text", text: said }] };
          for (const raw of asArray(run.content)) {
            const part = asDict(raw);
            if (part.kind !== "tool_use") continue;
            const useId = asString(pick(part, "toolUseId", "tool_use_id"));
            const known = Object.values(next.tools).find((tool) => tool.toolUseId === useId);
            next = withTool(next, { callId: known?.callId ?? useId, toolUseId: useId, name: part.name, input: part.input }, "pending");
          }
        }
        return next;
      }
      return state;
    }
    case FeedKind.modelRequested: {
      const address = asString(event["address"]);
      return { ...state, phase: LiveTurnPhase.Working, loopActivity: null, model: address !== "" ? address : state.model };
    }
    case FeedKind.modelGenerated:
      return typeof event["address"] === "string" && event["address"] !== "" ? { ...state, model: event["address"] } : state;
    case FeedKind.modelDelta: {
      const delta = asDict(event["delta"]);
      if (delta["kind"] === "text") {
        const index = typeof delta["index"] === "number" ? delta["index"] : 0;
        const text = asString(delta["text"]);
        if (text === "") return state;
        return {
          ...state,
          phase: phaseAfterTextDelta(state.phase, delta["phase"]),
          loopActivity: null,
          textBlocks: { ...state.textBlocks, [index]: (state.textBlocks[index] ?? "") + text },
          retrying: null,
        };
      }
      return delta["kind"] === "reasoning"
        ? { ...state, phase: advanceToWorking(state.phase), loopActivity: null, reasoning: state.reasoning + asString(delta["text"]) }
        : state;
    }
    case FeedKind.modelRetrying:
      return { ...state, textBlocks: {}, retrying: asString(event["reason"], "retrying the model call") };
    case FeedKind.modelFailed:
      return { ...state, error: errorText(event["error"]) || state.error };
    case FeedKind.toolCallsRequested:
      return asArray(event["calls"]).reduce<LiveTurn>(
        (acc, call) => withTool(acc, asDict(call), "pending"),
        { ...state, phase: LiveTurnPhase.Working, loopActivity: null },
      );
    case FeedKind.toolApprovalRequested:
      return withTool({ ...state, state: TurnStage.AwaitingApproval, phase: LiveTurnPhase.Working, loopActivity: null }, asDict(event["call"]), "awaiting_approval", {
        status: "awaiting_approval",
        askId: typeof event["askId"] === "string" ? event["askId"] : undefined,
        access: typeof event["access"] === "string" ? event["access"] : undefined,
      });
    case FeedKind.askRequested:
      return withTool({ ...state, state: TurnStage.AwaitingInput, phase: LiveTurnPhase.Working, loopActivity: null }, asDict(event["call"]), "awaiting_approval", {
        status: "awaiting_approval",
        askId: asString(asDict(event["ask"])["id"]) || undefined,
      });
    case FeedKind.askAnswered:
    case FeedKind.askExpired:
      return withTool({ ...state, state: TurnStage.Running, phase: LiveTurnPhase.Working }, asDict(event["call"]), "running", { status: "running" });
    case FeedKind.askDeclined:
      return withTool({ ...state, state: TurnStage.Running, phase: LiveTurnPhase.Working }, asDict(event["call"]), "failed", { status: "failed" });
    case FeedKind.toolApprovalAccepted:
      return withTool({ ...state, state: TurnStage.Running, phase: LiveTurnPhase.Working }, asDict(event["call"]), "running", { status: "running" });
    case FeedKind.toolApprovalDenied: {
      const denied = withTool(state, asDict(event["call"]), "denied", {
        status: "denied",
        reason: asString(event["reason"]) || undefined,
      });
      const stillAwaiting = Object.values(denied.tools).some((tool) => tool.status === "awaiting_approval");
      return denied.state === TurnStage.AwaitingApproval && !stillAwaiting
        ? { ...denied, state: TurnStage.Running, phase: LiveTurnPhase.Working }
        : denied;
    }
    case FeedKind.toolStarted:
      return withTool({ ...state, phase: LiveTurnPhase.Working, loopActivity: null }, asDict(event["call"]), "running", { status: "running" });
    case FeedKind.toolResult:
      return withTool(state, asDict(event["call"]), "succeeded");
    case FeedKind.runtimeUpdated: {
      const update = asDict(event["update"]);
      if (update.kind === "compacting") {
        if (compactionAt(state.parts, part => part.status === PartStatus.Running) >= 0) return state;
        return { ...state, loopActivity: TURN_STATUS_COPY.compactingContext, parts: [...state.parts, running(null)] };
      }
      if (update.kind === "compacted") return { ...state, loopActivity: null };
      if (update.kind === "compaction_failed") return { ...endCompactions(state), loopActivity: null };
      const used = update.used;
      if (update.kind !== "usage" || typeof used !== "number" || used <= 0) return state;
      const at = compactionAt(state.parts, part => part.status === PartStatus.Done && part.separator !== undefined);
      const part = state.parts[at];
      if (part?.kind !== "compaction" || part.status !== PartStatus.Done || part.separator?.placement !== "during" ||
          part.separator.tokensAfter !== null || part.separator.summaryId !== null) return state;
      const separator = { ...part.separator, tokensAfter: used };
      return { ...state, parts: turnCompaction(state.parts, at, () => done(part.node, separator)) };
    }
    case FeedKind.operationStarted: {
      const operation = asString(event["operation"]);
      const count = event["count"];
      const summarizing = operation === TURN_SUMMARY_OPERATION && typeof count === "number"
        ? count === 1 ? TURN_STATUS_COPY.summarizingTurn : TURN_STATUS_COPY.summarizingTurns.replace("{count}", String(count))
        : null;
      const activity = summarizing ?? LOOP_OPERATION_ACTIVITY[operation] ?? null;
      const nextPhase = advanceToWorking(state.phase);
      const nextActivity = activity ?? state.loopActivity;
      if (operation !== COMPACTION_OPERATION) {
        return nextPhase === state.phase && nextActivity === state.loopActivity
          ? state
          : { ...state, phase: nextPhase, loopActivity: nextActivity };
      }
      const node = asString(event["node"]) || null;
      const again = compactionAt(state.parts, (part) => part.status === PartStatus.Failed);
      if (again === state.parts.length - 1 && again >= 0) {
        return { ...state, phase: nextPhase, loopActivity: nextActivity, parts: turnCompaction(state.parts, again, (part) => running(part.node)) };
      }
      return { ...state, phase: nextPhase, loopActivity: nextActivity, parts: [...state.parts, running(node)] };
    }
    case FeedKind.operationFailed:
    case FeedKind.operationSkipped:
    case FeedKind.operationCompleted: {
      const operation = asString(asDict(event["run"])["operation"]);
      const activity = LOOP_OPERATION_ACTIVITY[operation] ?? null;
      const cleared = activity !== null && state.loopActivity === activity ? null : state.loopActivity;
      if (operation !== COMPACTION_OPERATION) {
        return cleared === state.loopActivity ? state : { ...state, loopActivity: cleared };
      }
      const at = compactionAt(state.parts, (part) => part.status === PartStatus.Running);
      if (at < 0) return cleared === state.loopActivity ? state : { ...state, loopActivity: cleared };
      return {
        ...state,
        loopActivity: cleared,
        parts: turnCompaction(state.parts, at, (part) => (kind === FeedKind.operationCompleted ? done(part.node) : failed(part.node))),
      };
    }
    case FeedKind.turnSeparator: {
      const separator = asDict(event["separator"]);
      if (separator["kind"] === "compacted" && separator["placement"] !== "after") {
        const placed = separator as unknown as CompactedSeparator;
        const at = compactionAt(state.parts, (part) => part.status === PartStatus.Running || (part.status === PartStatus.Done && part.separator === undefined));
        return {
          ...state,
          parts: at < 0 ? [...state.parts, done(null, placed)] : turnCompaction(state.parts, at, (part) => done(part.node, placed)),
        };
      }
      return ["settings_changed", "day_gap", "branched", "compacted", ...Object.values(WorkspaceSeparatorKind)].includes(asString(separator["kind"])) ? { ...state, separators: [...state.separators, separator as unknown as TurnSeparator] } : state;
    }
    case FeedKind.skillLoaded: {
      const names = (value: unknown): string[] => asArray(value).filter((name): name is string => typeof name === "string" && name !== "");
      const skills = asArray(event["skills"]).flatMap((entry) => {
        const skill = asDict(entry);
        const name = asString(skill["name"]);
        return name === "" ? [] : [{ name, size: typeof skill["size"] === "number" ? skill["size"] : 0 }];
      });
      const load: SkillLoad = { skills, unresolved: names(event["unresolved"]), tools: names(event["tools"]) };
      return skills.length + load.unresolved.length + load.tools.length === 0 ? state : { ...state, parts: [...state.parts, { kind: "skill", status: skillStatus(load, []), load, checks: [] }] };
    }
    case FeedKind.skillToolsChecked: {
      const skill = asString(event["skill"]);
      const loaded = asArray(event["loaded"]).filter((name): name is string => typeof name === "string" && name !== "");
      const unavailable = asArray(event["unavailable"]).flatMap((entry) => {
        const row = asDict(entry);
        const name = asString(row["name"]);
        const why = asString(row["why"]);
        return name === "" || why === "" ? [] : [{ name, why: why as SkillToolWhyName }];
      });
      if (skill === "" || loaded.length + unavailable.length === 0) return state;
      const check: SkillToolsCheck = { skill, loaded, unavailable };
      const last = state.parts[state.parts.length - 1];
      // The check follows the load that named the skill; without a load right before it, it stands alone.
      return last?.kind === "skill"
        ? { ...state, parts: [...state.parts.slice(0, -1), { ...last, status: skillStatus(last.load, [...last.checks, check]), checks: [...last.checks, check] }] }
        : { ...state, parts: [...state.parts, { kind: "skill", status: skillStatus(null, [check]), load: null, checks: [check] }] };
    }
    case FeedKind.turnPersisted: {
      const stage = stageOf(asString(event["state"]));
      return {
        ...state,
        state: stage === TurnStage.Unknown ? state.state : stage,
        usage: {
          inputTokens: Number(event["inputTokens"] ?? 0),
          outputTokens: Number(event["outputTokens"] ?? 0),
          cacheReadTokens: Number(event["cacheReadTokens"] ?? 0),
          cacheWriteTokens: Number(event["cacheWriteTokens"] ?? 0),
          costUsd: event["costUsd"] === null || event["costUsd"] === undefined ? null : String(event["costUsd"]),
        },
      };
    }
    case FeedKind.turnEnded: {
      const error = errorText(event["error"]);
      return endCompactions({
        ...state,
        turnId,
        state: endStage(state, event),
        phase: LiveTurnPhase.Finishing,
        loopActivity: null,
        textBlocks: {},
        retrying: null,
        error: error === "" ? state.error : error,
      });
    }
    case FeedKind.feedEnd: {
      const ended = endCompactions({
        ...state,
        state: endStage(state, event),
        ended: true,
        loopActivity: null,
        textBlocks: {},
        retrying: null,
      });
      return ended.state !== null && isTerminal(ended.state) ? { ...ended, tools: settledTools(ended.tools) } : ended;
    }
    case FeedKind.feedGap:
      return { ...state, gap: true };
    default:
      return state;
  }
}
