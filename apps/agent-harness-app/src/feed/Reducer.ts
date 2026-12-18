import { TURN_TRIGGERS, parseDelegateResults } from "@agent-harness/client-sdk";
import type { MethodResult } from "@agent-harness/client-sdk";

import { TextSourceKind, isHiddenTextSource } from "@agent-harness/protocol/TextSourceKind";
import { asArray, asDict, asString, pick } from "../lib/Json";
import type { Dict } from "../lib/Json";
import { FeedKind } from "./Kinds";
import { TurnStage, isTerminal, stageOf } from "./TurnStage";
import { attachmentsOf } from "../features/attachments/MessageAttachments";
import type { MessageAttachment, UserMessageView } from "../features/attachments/MessageAttachments";

// The live view of one turn, folded from its feed. `reduceFeed` is pure: the same lines in the same order always give the same state,
// a line at or below `lastSeq` is dropped (a resume may replay one), and a kind it does not know changes nothing.

/** One line of the feed as `turns.follow` delivers it: `{ v, c, e }`, `e` keeping the event's own camelCase fields. */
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
  /** What an answer names; set once the loop asks. */
  readonly askId: string | null;
  readonly access: string | null;
  readonly decidedBy: string | null;
  readonly reason: string | null;
};

/**
 * What a turn shows, in the order it happened: the model's reasoning, its text and its tool calls, and what came in while it worked: a message the person
 * sent (a steer) and the reports of sub-agents. The turn's first message is not a part: it opens the turn above them.
 */
export type Part =
  | { readonly kind: "text"; readonly text: string }
  | { readonly kind: "reasoning"; readonly text: string }
  | { readonly kind: "tool"; readonly callId: string }
  | { readonly kind: "user"; readonly message: UserMessageView }
  | { readonly kind: "report"; readonly results: readonly DelegateResult[] };

/** What changed since the timeline's previous turn (model, reasoning, a day gap, a branch): the engine's, as the transcript stores it. */
export type TurnSeparator = MethodResult<"sessions.transcript">["items"][number]["separators"][number] | WorkspaceSeparator;

/** The separators of a change in the session's folders. Typed here until the protocol's `TurnSeparator` has them (then they flow in from `MethodResult` and these go). A null branch is a detached head. */
export const WorkspaceSeparatorKind = { FolderAdded: "folder_added", BranchChanged: "branch_changed" } as const;
export type WorkspaceSeparator =
  | { readonly kind: typeof WorkspaceSeparatorKind.FolderAdded; readonly path: string; readonly branch: string | null }
  | { readonly kind: typeof WorkspaceSeparatorKind.BranchChanged; readonly path: string; readonly from: string | null; readonly to: string | null };

export type Usage = { readonly inputTokens: number; readonly outputTokens: number; readonly cacheReadTokens?: number; readonly cacheWriteTokens?: number; readonly costUsd: string | null };

/** What a user message after the first adds to the turn, in its place: the words the person said, then the reports that came with it. */
export function inlineParts(message: UserMessageView, results: readonly DelegateResult[]): Part[] {
  return [...(message.text === "" && message.attachments.length === 0 ? [] : [{ kind: "user" as const, message }]), ...(results.length === 0 ? [] : [{ kind: "report" as const, results }])];
}

/** One delegate's result as read from a `<delegate_result>` block of a user message (`parseDelegateResults`). */
export type DelegateResult = ReturnType<typeof parseDelegateResults>["results"][number];

/** The `trigger` of a turn that a delegate's result started. */
export const JOB_RESULT_TRIGGER = TURN_TRIGGERS[0];

/** One `skill.loaded` event: the skills put in the context, the names that did not resolve, and the tools the skills added. */
export type SkillLoad = {
  readonly skills: readonly { readonly name: string; readonly size: number }[];
  readonly unresolved: readonly string[];
  readonly tools: readonly string[];
};

/** Why a tool a skill names was not loaded (`SkillToolWhy` in the agent package, as it comes on the wire). */
export type SkillToolWhyName = "denied" | "disabled" | "missing" | "deferred_refused";

/** One `skill.tools_checked` event: the tools a skill's `allowed-tools` got loaded, and those that could not be. */
export type SkillToolsCheck = {
  readonly skill: string;
  readonly loaded: readonly string[];
  readonly unavailable: readonly { readonly name: string; readonly why: SkillToolWhyName }[];
};

export type LiveTurn = {
  readonly turnId: string | null;
  /** The first user message without its result blocks: what the person said ("" for a turn a result started). */
  readonly userText: string;
  readonly userMessages: readonly UserMessageView[];
  readonly attachments: readonly MessageAttachment[];
  /** The first user message has come (its blocks may have left `userText` empty). */
  readonly userSeen: boolean;
  /** What started the turn when it was not a person (`job_result`), and the job of its first result. */
  readonly trigger: string | null;
  readonly jobId: string | null;
  /** Every result of every user message of the turn, in order: a batch, and one steered into the running turn. */
  readonly delegateResults: readonly DelegateResult[];
  readonly parts: readonly Part[];
  readonly tools: Readonly<Record<string, ToolView>>;
  /** Text of the model call in flight, before its message is stored. */
  readonly streaming: string;
  readonly reasoning: string;
  readonly state: TurnStage | null;
  readonly ended: boolean;
  readonly error: string | null;
  /** Set while the loop retries a model call. */
  readonly retrying: string | null;
  readonly usage: Usage | null;
  /** The `<provider>:<model>` address that answered, from `model.requested` / `model.generated`; null until a call is made. */
  readonly model: string | null;
  /** A `feed.gap` came: the live view has a hole, reload the transcript. */
  readonly gap: boolean;
  /** The dividers above the turn, from `turn.separator` lines. */
  readonly separators: readonly TurnSeparator[];
  /** The `skill.loaded` rows of the turn, in order. Live only: the stored transcript carries none. */
  readonly skillLoads: readonly SkillLoad[];
  /** The `skill.tools_checked` rows of the turn, in order. Live only. */
  readonly skillChecks: readonly SkillToolsCheck[];
  /** When the turn began and ended, in epoch ms, from the `at` of the feed lines (null until a line carries one): the clock of the "Working for" row. */
  readonly startedAt: number | null;
  readonly endedAt: number | null;
  readonly lastSeq: number;
};

export const emptyLiveTurn = (userText = "", turnId: string | null = null): LiveTurn => ({
  turnId,
  userText,
  userMessages: userText === "" ? [] : [{ messageId: null, text: userText, attachments: [] }],
  attachments: [],
  // The text above is optimistic. The first feed message replaces it with canonical text and files.
  userSeen: false,
  trigger: null,
  jobId: null,
  delegateResults: [],
  parts: [],
  tools: {},
  streaming: "",
  reasoning: "",
  state: null,
  ended: false,
  error: null,
  retrying: null,
  usage: null,
  model: null,
  gap: false,
  separators: [],
  skillLoads: [],
  skillChecks: [],
  startedAt: null,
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

/** A tool result's text and error flag from a call's `result` (an open map) or a message part. */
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

/** The reasoning blocks of a stored assistant message, joined: what the model thought before it answered (a block with no text, only a signature, says nothing). */
export const reasoningOf = (message: Dict): string =>
  asArray(message["content"])
    .map(asDict)
    .filter((part) => part["kind"] === "reasoning")
    .map((part) => asString(part["text"]))
    .filter((text) => text !== "")
    .join("\n\n");

const sourceKindOf = (part: Dict): string | undefined => (part["kind"] === "text" ? (asDict(part["source"])["kind"] as string | undefined) : undefined);

/** A text part the host added for the model: a skill body (a `$skill` mention) or a prompt command's expansion. The person does not read it as typed: the app hides it (core `TextSourceKind`; the app reads plain data). */
export const isHiddenContextPart = (part: Dict): boolean => isHiddenTextSource(sourceKindOf(part));

/** The names of the skills a stored message loaded, in order: read from the `source` of its text parts, never from the text. */
export const skillsOf = (message: Dict): string[] =>
  asArray(message["content"])
    .map(asDict)
    .filter((part) => sourceKindOf(part) === TextSourceKind.Skill)
    .map((part) => asString(asDict(part["source"])["name"]))
    .filter((name) => name !== "");

/**
 * The text parts of a stored message, joined, without its turn notes and hidden context parts (a skill body, a prompt command's expansion; the line typed for the command is not hidden: it is the text shown): every leading `<note name="...">...</note>` text part of a user
 * message (the run ends at the first part that is not one, and the last part is never a note) is a fact told to the model, not something the person wrote
 * (`aiIsNotePart` in core; the app reads plain data, so the rule is repeated here).
 */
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
    .join("");

const errorText = (error: unknown): string => asString(asDict(error)["message"], typeof error === "string" ? error : "");

/** Fold one feed line into the turn. */
export function reduceFeed(state: LiveTurn, line: FeedLine): LiveTurn {
  const event = asDict(line.e);
  const seq = typeof event["seq"] === "number" ? event["seq"] : null;
  const kind = asString(event["kind"]);
  // `feed.end` carries the seq of the last event (the SDK contract), so the seq guard must not drop it; applying it twice changes nothing.
  if (seq !== null && seq <= state.lastSeq && kind !== FeedKind.feedEnd) {
    return state;
  }
  const next = withClock(reduceKind(state, kind, event), kind, event);
  return seq === null ? next : { ...next, lastSeq: Math.max(seq, state.lastSeq) };
}

/** The turn's clock from a line's `at`: the first line starts it, the line that ends the turn ends it. */
function withClock(state: LiveTurn, kind: string, event: Dict): LiveTurn {
  const at = typeof event["at"] === "string" ? Date.parse(event["at"]) : Number.NaN;
  if (Number.isNaN(at)) return state;
  const ends = kind === FeedKind.turnEnded || kind === FeedKind.feedEnd;
  return { ...state, startedAt: state.startedAt ?? at, endedAt: ends ? (state.endedAt ?? at) : state.endedAt };
}

/** The stage an end line gives: its own word when known, else the terminal stage already reached, else the final answer (an ended turn is never left running). */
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
      const text = textOf(message);
      if (message["role"] === "user") {
        const { results, rest } = parseDelegateResults(text);
        const first = !state.userSeen;
        const said = { messageId: null, text: rest, attachments: attachmentsOf(message), skills: skillsOf(message) };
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
        return { ...state, turnId, streaming: "", reasoning: "", attachments: [...state.attachments, ...attachmentsOf(message)], parts: [...state.parts, ...(thought === "" ? [] : [{ kind: "reasoning" as const, text: thought }]), ...(text === "" ? [] : [{ kind: "text" as const, text }])] };
      }
      return state;
    }
    case FeedKind.modelRequested:
    case FeedKind.modelGenerated:
      return typeof event["address"] === "string" && event["address"] !== "" ? { ...state, model: event["address"] } : state;
    case FeedKind.modelDelta: {
      const delta = asDict(event["delta"]);
      if (delta["kind"] === "text") {
        return { ...state, streaming: state.streaming + asString(delta["text"]), retrying: null };
      }
      return delta["kind"] === "reasoning" ? { ...state, reasoning: state.reasoning + asString(delta["text"]) } : state;
    }
    case FeedKind.modelRetrying:
      return { ...state, streaming: "", retrying: asString(event["reason"], "retrying the model call") };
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
    // The model's questions (ours or a CLI's `ask_user_question`): the call waits for a person, and the ask names the answer's target.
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
    case FeedKind.turnSeparator: {
      const separator = asDict(event["separator"]);
      return ["settings_changed", "day_gap", "branched", ...Object.values(WorkspaceSeparatorKind)].includes(asString(separator["kind"])) ? { ...state, separators: [...state.separators, separator as unknown as TurnSeparator] } : state;
    }
    case FeedKind.skillLoaded: {
      const names = (value: unknown): string[] => asArray(value).filter((name): name is string => typeof name === "string" && name !== "");
      const skills = asArray(event["skills"]).flatMap((entry) => {
        const skill = asDict(entry);
        const name = asString(skill["name"]);
        return name === "" ? [] : [{ name, size: typeof skill["size"] === "number" ? skill["size"] : 0 }];
      });
      const load: SkillLoad = { skills, unresolved: names(event["unresolved"]), tools: names(event["tools"]) };
      return skills.length + load.unresolved.length + load.tools.length === 0 ? state : { ...state, skillLoads: [...state.skillLoads, load] };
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
      return skill === "" || loaded.length + unavailable.length === 0 ? state : { ...state, skillChecks: [...state.skillChecks, { skill, loaded, unavailable }] };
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
      return { ...state, turnId, state: endStage(state, event), ended: true, streaming: "", retrying: null, error: error === "" ? state.error : error };
    }
    case FeedKind.feedEnd:
      return { ...state, state: endStage(state, event), ended: true, streaming: "", retrying: null };
    case FeedKind.feedGap:
      return { ...state, gap: true };
    default:
      // `kind` is an open wire string: one this reader does not know (a newer engine sends it) changes nothing
      return state;
  }
}
