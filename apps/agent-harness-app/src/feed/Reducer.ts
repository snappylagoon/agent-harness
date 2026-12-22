import { TURN_TRIGGERS, parseDelegateResults } from "@agent-harness/client-sdk";
import type { MethodResult } from "@agent-harness/client-sdk";

import { OPERATIONS } from "../../../../packages/core/src/operations/Names";
import { TextSourceKind, isHiddenTextSource } from "@agent-harness/protocol/TextSourceKind";
import { AiMessageSource } from "@agent-harness/protocol/TranscriptMessages";
import { asArray, asDict, asString, pick } from "../lib/Json";
import type { Dict } from "../lib/Json";
import { FeedKind } from "./Kinds";
import { TurnStage, isTerminal, stageOf } from "./TurnStage";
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
  readonly askId: string | null;
  readonly access: string | null;
  readonly decidedBy: string | null;
  readonly reason: string | null;
  /** Set when `output` is only the start of the result (a lean read): the size of the whole output in bytes. */
  readonly outputBytes?: number;
};

export type Part =
  | { readonly kind: "text"; readonly text: string }
  | { readonly kind: "reasoning"; readonly text: string }
  | { readonly kind: "tool"; readonly callId: string }
  /** A message that came in during the turn (a steer): in the turn only once it was applied, so always done. */
  | { readonly kind: "user"; readonly status: typeof PartStatus.Done; readonly message: UserMessageView }
  /** Sub-agent results: done when every result is, failed when one failed, stopped, ran out of budget or was lost. */
  | { readonly kind: "report"; readonly status: Settled; readonly results: readonly DelegateResult[] }
  /** Skills loaded for the turn: failed when none could load and some name did not resolve or some tool was unavailable. */
  | { readonly kind: "skill"; readonly status: Settled; readonly load: SkillLoad | null; readonly checks: readonly SkillToolsCheck[] }
  | CompactionPart;

/** Why a compaction did not finish, when the feed or the stored turn says (a failed run through the feed does not). */
export type CompactionError = { readonly code: string; readonly message: string };

/** One compaction line, by status: each status holds only its own data. */
export type CompactionPart =
  | { readonly kind: "compaction"; readonly node: string | null; readonly status: typeof PartStatus.Running }
  | { readonly kind: "compaction"; readonly node: string | null; readonly status: typeof PartStatus.Done; readonly separator: CompactedSeparator | null }
  | { readonly kind: "compaction"; readonly node: string | null; readonly status: typeof PartStatus.Failed; readonly error: CompactionError | null };

type CompactedSeparator = Extract<TurnSeparator, { readonly kind: "compacted" }>;

/**
 * Where an event of a turn stands, the same four words for every kind of part that is an event (a tool call, a steer
 * message, a sub-agent report, a skill load, a compaction). `waiting` means it needs a person (an approval or a question).
 * Text and reasoning are not events and have none.
 */
export const PartStatus = { Running: "running", Waiting: "waiting", Done: "done", Failed: "failed" } as const;
export type PartStatus = (typeof PartStatus)[keyof typeof PartStatus];

/** What a status means for an event that is over by the time the turn shows it (it can only have worked or not). */
type Settled = typeof PartStatus.Done | typeof PartStatus.Failed;

const COMPACTION_OPERATION: string = OPERATIONS["summaries.session"].id;

const compactionAt = (parts: readonly Part[], wanted: (part: CompactionPart) => boolean): number =>
  parts.findLastIndex((part) => part.kind === "compaction" && wanted(part));

const running = (node: string | null): CompactionPart => ({ kind: "compaction", node, status: PartStatus.Running });
const done = (node: string | null, separator: CompactedSeparator | null): CompactionPart => ({ kind: "compaction", node, status: PartStatus.Done, separator });
const failed = (node: string | null, error: CompactionError | null = null): CompactionPart => ({ kind: "compaction", node, status: PartStatus.Failed, error });

/** The compaction part at `at`, turned into `next(part)`. */
function turnCompaction(parts: readonly Part[], at: number, next: (part: CompactionPart) => CompactionPart): readonly Part[] {
  return parts.map((part, index) => (index === at && part.kind === "compaction" ? next(part) : part));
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

export function inlineParts(message: UserMessageView, results: readonly DelegateResult[]): Part[] {
  return [
    ...(message.text === "" && message.attachments.length === 0 ? [] : [{ kind: "user" as const, status: PartStatus.Done, message }]),
    ...(results.length === 0 ? [] : [{ kind: "report" as const, status: reportStatus(results), results }]),
  ];
}

export const reportStatus = (results: readonly DelegateResult[]): Settled => (results.every((result) => result.status === "done") ? PartStatus.Done : PartStatus.Failed);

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

export type DelegateResult = ReturnType<typeof parseDelegateResults>["results"][number];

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
  readonly trigger: string | null;
  readonly jobId: string | null;
  readonly delegateResults: readonly DelegateResult[];
  readonly parts: readonly Part[];
  readonly tools: Readonly<Record<string, ToolView>>;
  readonly textBlocks: Readonly<Record<number, string>>;
  readonly reasoning: string;
  readonly state: TurnStage | null;
  readonly ended: boolean;
  readonly error: string | null;
  readonly retrying: string | null;
  readonly usage: Usage | null;
  readonly model: string | null;
  readonly gap: boolean;
  readonly separators: readonly TurnSeparator[];
  readonly startedAt: number | null;
  readonly partTimes: readonly (number | null)[];
  readonly endedAt: number | null;
  readonly lastSeq: number;
};

export const emptyLiveTurn = (userText = "", turnId: string | null = null): LiveTurn => ({
  turnId,
  userText,
  userMessages: userText === "" ? [] : [{ messageId: null, text: userText, attachments: [] }],
  attachments: [],
  userSeen: false,
  trigger: null,
  jobId: null,
  delegateResults: [],
  parts: [],
  tools: {},
  textBlocks: {},
  reasoning: "",
  state: null,
  ended: false,
  error: null,
  retrying: null,
  usage: null,
  model: null,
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
    askId: previous?.askId ?? null,
    access: previous?.access ?? null,
    decidedBy: asString(call["decidedBy"], previous?.decidedBy ?? "") || null,
    reason: previous?.reason ?? null,
  };
};

const withTool = (state: LiveTurn, call: Dict, fallback: ToolStatus, extra: Partial<ToolView> = {}): LiveTurn => {
  const callId = asString(call["callId"]);
  if (callId === "") {
    return state;
  }
  const merged = { ...toolFromCall(call, state.tools[callId], fallback), ...extra };
  const known = callId in state.tools;
  return { ...state, tools: { ...state.tools, [callId]: merged }, parts: known ? state.parts : [...state.parts, { kind: "tool", callId }] };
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
    case FeedKind.turnStarted:
      return { ...state, turnId, state: TurnStage.Running, retrying: null };
    case FeedKind.turnResumed:
      return { ...state, turnId, state: TurnStage.Running };
    case FeedKind.turnSuspended: {
      const asks = Object.values(state.tools).some((tool) => tool.status === "awaiting_approval");
      return { ...state, state: asks ? TurnStage.AwaitingApproval : TurnStage.AwaitingInput };
    }
    case FeedKind.messageAppended: {
      const message = asDict(event["message"]);
      if (pick(event, "producedBy", "produced_by") === AiMessageSource.Summary) return state;
      const text = textOf(message);
      if (message["role"] === "user") {
        const { results, rest } = parseDelegateResults(text);
        const first = !state.userSeen;
        const said = {
          messageId: null,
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
          userMessages: [...(first ? [] : state.userMessages), said],
          parts: first ? state.parts : [...state.parts, ...inlineParts(said, results)],
          trigger: started ? JOB_RESULT_TRIGGER : state.trigger,
          jobId: started ? (results[0]?.job_id ?? null) : state.jobId,
          delegateResults: results.length === 0 ? state.delegateResults : [...state.delegateResults, ...results],
        };
      }
      if (message["role"] === "assistant") {
        const thought = state.reasoning !== "" ? state.reasoning : reasoningOf(message);
        return { ...state, turnId, textBlocks: {}, reasoning: "", attachments: [...state.attachments, ...attachmentsOf(message)], parts: [...state.parts, ...(thought === "" ? [] : [{ kind: "reasoning" as const, text: thought }]), ...(text === "" ? [] : [{ kind: "text" as const, text }])] };
      }
      return state;
    }
    case FeedKind.modelRequested:
    case FeedKind.modelGenerated:
      return typeof event["address"] === "string" && event["address"] !== "" ? { ...state, model: event["address"] } : state;
    case FeedKind.modelDelta: {
      const delta = asDict(event["delta"]);
      if (delta["kind"] === "text") {
        const index = typeof delta["index"] === "number" ? delta["index"] : 0;
        const text = asString(delta["text"]);
        if (text === "") return state;
        return { ...state, textBlocks: { ...state.textBlocks, [index]: (state.textBlocks[index] ?? "") + text }, retrying: null };
      }
      return delta["kind"] === "reasoning" ? { ...state, reasoning: state.reasoning + asString(delta["text"]) } : state;
    }
    case FeedKind.modelRetrying:
      return { ...state, textBlocks: {}, retrying: asString(event["reason"], "retrying the model call") };
    case FeedKind.modelFailed:
      return { ...state, error: errorText(event["error"]) || state.error };
    case FeedKind.toolCallsRequested:
      return asArray(event["calls"]).reduce<LiveTurn>((acc, call) => withTool(acc, asDict(call), "pending"), state);
    case FeedKind.toolApprovalRequested:
      return withTool({ ...state, state: TurnStage.AwaitingApproval }, asDict(event["call"]), "awaiting_approval", {
        status: "awaiting_approval",
        askId: typeof event["askId"] === "string" ? event["askId"] : null,
        access: typeof event["access"] === "string" ? event["access"] : null,
      });
    case FeedKind.askRequested:
      return withTool({ ...state, state: TurnStage.AwaitingInput }, asDict(event["call"]), "awaiting_approval", {
        status: "awaiting_approval",
        askId: asString(asDict(event["ask"])["id"]) || null,
      });
    case FeedKind.askAnswered:
      return withTool({ ...state, state: TurnStage.Running }, asDict(event["call"]), "running", { status: "running" });
    case FeedKind.askDeclined:
    case FeedKind.askExpired:
      return withTool({ ...state, state: TurnStage.Running }, asDict(event["call"]), "failed", { status: "failed" });
    case FeedKind.toolApprovalAccepted:
      return withTool({ ...state, state: TurnStage.Running }, asDict(event["call"]), "running", { status: "running" });
    case FeedKind.toolApprovalDenied:
      return withTool(state, asDict(event["call"]), "denied", { status: "denied", reason: asString(event["reason"]) || null });
    case FeedKind.toolStarted:
      return withTool(state, asDict(event["call"]), "running", { status: "running" });
    case FeedKind.toolResult:
      return withTool(state, asDict(event["call"]), "succeeded");
    case FeedKind.operationStarted: {
      if (asString(event["operation"]) !== COMPACTION_OPERATION) return state;
      const node = asString(event["node"]) || null;
      const again = compactionAt(state.parts, (part) => part.status === PartStatus.Failed);
      if (again === state.parts.length - 1 && again >= 0) return { ...state, parts: turnCompaction(state.parts, again, (part) => running(part.node)) };
      return { ...state, parts: [...state.parts, running(node)] };
    }
    case FeedKind.operationFailed:
    case FeedKind.operationSkipped:
    case FeedKind.operationCompleted: {
      if (asString(asDict(event["run"])["operation"]) !== COMPACTION_OPERATION) return state;
      const at = compactionAt(state.parts, (part) => part.status === PartStatus.Running);
      if (at < 0) return state;
      return { ...state, parts: turnCompaction(state.parts, at, (part) => (kind === FeedKind.operationCompleted ? done(part.node, null) : failed(part.node))) };
    }
    case FeedKind.turnSeparator: {
      const separator = asDict(event["separator"]);
      if (separator["kind"] === "compacted" && separator["placement"] !== "after") {
        const placed = separator as unknown as CompactedSeparator;
        const at = compactionAt(state.parts, (part) => part.status === PartStatus.Running || (part.status === PartStatus.Done && part.separator === null));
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
      return endCompactions({ ...state, turnId, state: endStage(state, event), ended: true, textBlocks: {}, retrying: null, error: error === "" ? state.error : error });
    }
    case FeedKind.feedEnd:
      return endCompactions({ ...state, state: endStage(state, event), ended: true, textBlocks: {}, retrying: null });
    case FeedKind.feedGap:
      return { ...state, gap: true };
    default:
      return state;
  }
}
