import type { MethodResult } from "@agent-harness/client-sdk";
import { COMPACTION_FAILED_SEPARATOR, claimCompactions, CONTEXT_COMPACTED_EXTENSION, REPAIR_REQUESTED_EXTENSION, SUMMARIZED_EXTENSION, SUMMARY_FAILED_EXTENSION } from "@agent-harness/protocol/TranscriptMessages";
import type { CompactionRecord } from "@agent-harness/protocol/TranscriptMessages";

import { asArray, asDict, asString, pick } from "../lib/Json";
import type { Dict } from "../lib/Json";
import { QUESTION_TOOL } from "../features/chat/ComposerContextMenuAsk";
import { settledTools, inlineParts, newReports, promptsOf, readResult, reasoningOf, skillsOf, streamingTextOf, textOf, toolStatusOf } from "./Reducer";
import { parseAssignmentResults } from "@agent-harness/client-sdk";
import { PartStatus } from "./Reducer";
import type { CompactionError, AssignmentResult, LiveTurn, Part, ToolView, TurnSeparator, Usage } from "./Reducer";
import { TurnStage, isLive, isTerminal, stageOf } from "./TurnStage";
import { LiveTurnPhase } from "./TurnStatus";
import { expandWorkBoundaries } from "./WorkBoundaries";
import { assistantRuns } from "./AssistantContent";
import { attachmentsOf, referencesOf } from "../features/attachments/MessageAttachments";
import type { MessageAttachment, UserMessageView } from "../features/attachments/MessageAttachments";


export type TurnView = {
  readonly turnId: string;
  /** A tool result in this view is clipped: the whole turn is read (`turns.get`) when a work drawer of it opens. */
  readonly clipped?: boolean;
  /** Only the newest steps are loaded: older messages are read below this sequence. */
  readonly older?: number;
  /** A part of the turn was read by itself: rows are identified from the end, which prepending leaves alone. */
  readonly paged?: boolean;
  readonly state: TurnStage;
  readonly live: boolean;
  readonly phase?: LiveTurnPhase;
  readonly loopActivity?: string | null;
  readonly userText: string;
  readonly userMessages: readonly UserMessageView[];
  readonly attachments: readonly MessageAttachment[];
  readonly trigger: string | null;
  readonly jobId: string | null;
  readonly assignmentResults: readonly AssignmentResult[];
  readonly parts: readonly Part[];
  readonly tools: Readonly<Record<string, ToolView>>;
  readonly streaming: string;
  readonly reasoning: string;
  readonly error: string | null;
  readonly retrying: string | null;
  readonly usage: Usage | null;
  readonly model: string | null;
  readonly harness?: string | null;
  readonly answerMessageId: string | null;
  readonly userMessageId: string | null;
  readonly separators: readonly TurnSeparator[];
  readonly startedAt?: number | null;
  readonly partTimes?: readonly (number | null)[];
  readonly endedAt?: number | null;
  /** A stop is in flight: the turn still runs until the host settles it as canceled. */
  readonly cancelling?: boolean;
};

export type TranscriptTurn = MethodResult<"sessions.transcript">["items"][number];

export function withStoredContext(live: TurnView, stored?: TurnView): TurnView {
  if (stored === undefined || stored.turnId !== live.turnId) return live;
  if (isTerminal(stored.state)) return stored;
  const saved = stored.assignmentResults;
  return {
    ...live,
    trigger: live.trigger ?? stored.trigger,
    jobId: live.jobId ?? stored.jobId,
    assignmentResults: saved.length === 0 ? live.assignmentResults : [...saved, ...newReports(saved, live.assignmentResults)],
    userText: live.userText === "" ? stored.userText : live.userText,
    separators: live.separators.length > 0 ? live.separators : stored.separators,
    startedAt: live.startedAt ?? stored.startedAt,
  };
}

export function viewOfLive(live: LiveTurn, turnId: string): TurnView {
  const stage = live.state ?? TurnStage.Running;
  const settled = live.ended;
  return {
    turnId: live.turnId ?? turnId,
    state: stage,
    live: !settled && (live.phase === LiveTurnPhase.Finishing || isLive(stage, settled)),
    phase: live.phase,
    loopActivity: live.loopActivity,
    userText: live.userText,
    userMessages: live.userMessages,
    attachments: live.attachments,
    trigger: live.trigger,
    jobId: live.jobId,
    assignmentResults: live.assignmentResults,
    parts: live.parts,
    tools: live.tools,
    streaming: streamingTextOf(live),
    reasoning: live.reasoning,
    error: live.error,
    retrying: live.retrying,
    usage: live.usage,
    model: live.model,
    harness: live.harness,
    answerMessageId: null,
    userMessageId: null,
    separators: live.separators,
    startedAt: live.startedAt,
    partTimes: live.partTimes,
    endedAt: live.endedAt,
  };
}

export const clippedNote = (bytes: number): string => `\n… clipped: ${bytes < 1024 * 1024 ? `${(bytes / 1024).toFixed(1)} KB` : `${(bytes / (1024 * 1024)).toFixed(1)} MB`} in full. Open the work steps to load it.`;

const timeOf = (stamp: string | null): number | null => (stamp === null || Number.isNaN(Date.parse(stamp)) ? null : Date.parse(stamp));

const usageOf = (turn: TranscriptTurn["turn"]): Usage | null =>
  turn.inputTokens + turn.outputTokens === 0 && turn.costUsd === null
    ? null
    : { inputTokens: turn.inputTokens, outputTokens: turn.outputTokens, cacheReadTokens: turn.cacheReadTokens, cacheWriteTokens: turn.cacheWriteTokens, costUsd: turn.costUsd === null ? null : String(turn.costUsd) };

type CompactedSeparator = Extract<TurnSeparator, { readonly kind: "compacted" }>;

/** The step records of a raw turn, in sequence order, paired with the separators they stand for (see `claimCompactions`). */
function claimSeparators(
  messages: readonly { readonly message: unknown }[],
  free: readonly CompactedSeparator[],
  placed: ReadonlyMap<string, CompactedSeparator>,
): Map<object, CompactedSeparator> {
  const records: CompactionRecord<object>[] = [];
  for (const { message } of messages) {
    const step = message as unknown as Dict;
    if ((step["role"] as string) !== "step") continue;
    for (const raw of asArray(step["content"])) {
      const record = asDict(raw);
      if (record["kind"] !== "extension") continue;
      records.push({ key: raw as object, type: asString(record["type"]), tokensBefore: pick(record, "tokensBefore", "tokens_before"), tokensAfter: pick(record, "tokensAfter", "tokens_after"), summaryMessageId: asString(pick(record, "summaryMessageId", "summary_message_id")) });
    }
  }
  return claimCompactions(records, free, (id) => placed.has(id));
}

export function viewOfTranscript(item: TranscriptTurn): TurnView {
  const calls = new Map<string, ToolView>();
  const nonRetryableCalls = new Set<string>();
  for (const stored of item.toolCalls) {
    const call = asDict(stored.call);
    const result = readResult(call["result"]);
    const error = asDict(call["error"]);
    if (error["retryable"] === false) nonRetryableCalls.add(stored.toolUseId);
    const status = toolStatusOf(call["state"] ?? stored.state);
    calls.set(stored.toolUseId, {
      callId: stored.callId,
      toolUseId: stored.toolUseId,
      name: asString(call["name"], "tool"),
      input: asDict(call["input"]),
      status,
      output: result?.output ?? (Object.keys(error).length > 0 ? asString(error["message"], JSON.stringify(error)) : null),
      isError: result?.isError ?? (status === "failed" || status === "denied"),
      askId: status === "awaiting_approval" ? `${asString(call["name"]) === QUESTION_TOOL ? "ask" : "approve"}:${stored.toolUseId}` : undefined,
      access: undefined,
      decidedBy: asString(call["decidedBy"]) || undefined,
      reason: undefined,
    });
  }
  const tools: Record<string, ToolView> = {};
  const parts: Part[] = [];
  let userText = "";
  const userMessages: UserMessageView[] = [];
  const attachments: MessageAttachment[] = [];
  let userSeen = false;
  const assignmentResults: AssignmentResult[] = [];
  let userMessageId: string | null = null;
  let answerMessageId: string | null = null;
  const messages = expandWorkBoundaries([...item.messages].sort((a, b) => a.sequence - b.sequence), item.olderBeforeSequence ?? null);
  const hidden = new Set<string>();
  for (const { message } of messages) {
    if ((message.role as string) !== "step") continue;
    for (const raw of asArray(message.content)) {
      const part = asDict(raw);
      if (part["kind"] !== "extension") continue;
      if (part["type"] === SUMMARIZED_EXTENSION) {
        hidden.add(asString(pick(part, "summaryMessageId", "summary_message_id")));
      } else if (part["type"] === CONTEXT_COMPACTED_EXTENSION) {
        // A checkpoint id is no message id, so this hides only an in-transcript summary message; a stage 1 or 2 record has no body to hide.
        hidden.add(asString(pick(part, "activeSummaryId", "active_summary_id")));
      } else if (part["type"] === REPAIR_REQUESTED_EXTENSION &&
        asArray(pick(part, "toolUseIds", "tool_use_ids")).some((id) => nonRetryableCalls.has(asString(id)))) {
        hidden.add(asString(pick(part, "messageId", "message_id")));
      }
    }
  }
  const placed = new Map<string, Extract<TurnSeparator, { readonly kind: "compacted" }>>();
  // In a partial read a line older than the oldest message held belongs to a page not read yet.
  const olderThan = item.olderBeforeSequence ?? null;
  const wireSeparators = (item.separators ?? []).filter((separator) => {
    if (olderThan === null || (separator.kind !== COMPACTION_FAILED_SEPARATOR && !(separator.kind === "compacted" && separator.placement === "during"))) return true;
    const at = (separator as { readonly beforeSequence?: number }).beforeSequence;
    return at === undefined || at >= olderThan;
  });
  const turnSeparators = wireSeparators.filter((separator): separator is TurnSeparator => separator.kind !== COMPACTION_FAILED_SEPARATOR);
  // A compaction that failed has no part in the stored messages (its step record is not sent); the server says which message it came before.
  const failedBefore = new Map<string, CompactionError[]>();
  const failedAtEnd: CompactionError[] = [];
  for (const separator of wireSeparators) {
    if (separator.kind !== COMPACTION_FAILED_SEPARATOR) continue;
    const error = { code: separator.code, message: separator.message };
    const before = separator.beforeMessageId;
    if (before != null && messages.some((one) => one.id === before)) failedBefore.set(before, [...(failedBefore.get(before) ?? []), error]);
    else failedAtEnd.push(error);
  }
  for (const separator of turnSeparators) {
    if (separator.kind !== "compacted" || separator.placement === "after") continue;
    const anchor = separator.summaryMessageId;
    if (anchor != null && messages.some((one) => one.id === anchor)) placed.set(anchor, separator);
  }
  // A stage 1 or 2 compaction has no summary message to anchor it, but its record sits in a step message at the point it happened: the separator that matches the record's token counts is placed there, so the sections between compactions survive a reload.
  const unanchored = turnSeparators.filter((separator): separator is Extract<TurnSeparator, { readonly kind: "compacted" }> => separator.kind === "compacted" && separator.placement === "during" && separator.summaryMessageId == null);
  const anchored = new Set<TurnSeparator>();
  // Which step record stands for which separator, decided before the walk so the two kinds of record cannot take each other's.
  const claimed = claimSeparators(messages, unanchored, placed);
  const partTimes: (number | null)[] = [];
  const stamp = (at: number | null): void => {
    while (partTimes.length < parts.length) partTimes.push(at);
  };
  let when: number | null = null;
  for (const stored of messages) {
    stamp(when);
    when = timeOf(stored.createdAt);
    const message = stored.message as unknown as Dict;
    const role = message["role"];
    // A compaction line goes just before the message its separator names: the summary message itself, or (when the server hid that one) the first message after it.
    for (const error of failedBefore.get(stored.id) ?? []) parts.push({ kind: "compaction", node: null, status: PartStatus.Failed, error });
    const compacted = placed.get(stored.id);
    if (compacted !== undefined) parts.push({ kind: "compaction", node: null, status: PartStatus.Done, separator: compacted });
    if ((role as string) === "step") {
      for (const raw of asArray(message["content"])) {
        const record = asDict(raw);
        if (record["type"] === SUMMARY_FAILED_EXTENSION) {
          parts.push({ kind: "compaction", node: null, status: PartStatus.Failed, error: { code: asString(record["code"]), message: asString(record["message"]) } });
        } else {
          const match = claimed.get(raw as object);
          if (match !== undefined) {
            anchored.add(match);
            parts.push({ kind: "compaction", node: null, status: PartStatus.Done, separator: match });
          }
        }
      }
      continue;
    }
    if (role === "user") {
      if (hidden.has(stored.id)) continue;
      const { results: incoming, rest } = parseAssignmentResults(textOf(message));
      const results = newReports(assignmentResults, incoming);
      assignmentResults.push(...results);
      const said = {
        messageId: stored.id,
        text: rest,
        attachments: attachmentsOf(message),
        skills: skillsOf(message),
        prompts: promptsOf(message),
        references: referencesOf(message),
      };
      userMessages.push(said);
      if (userSeen) {
        parts.push(...inlineParts(said, results));
      }
      if (!userSeen) {
        userSeen = true;
        userText = rest;
        userMessageId = stored.id;
      }
    } else if (role === "assistant") {
      attachments.push(...attachmentsOf(message));
      for (const run of assistantRuns(message)) {
        const thought = reasoningOf(run);
        if (thought !== "") {
          parts.push({ kind: "reasoning", text: thought });
        }
        const text = textOf(run);
        if (text !== "") {
          parts.push({ kind: "text", text });
          answerMessageId = stored.id;
        }
        for (const raw of asArray(run["content"])) {
          const part = asDict(raw);
          if (part["kind"] !== "tool_use") {
            continue;
          }
          const useId = asString(pick(part, "toolUseId", "tool_use_id"));
          const known = calls.get(useId);
          const tool: ToolView = known ?? {
            callId: useId,
            toolUseId: useId,
            name: asString(part["name"], "tool"),
            input: asDict(part["input"]),
            status: "pending",
            output: null,
            isError: false,
            askId: undefined,
            access: undefined,
            decidedBy: undefined,
            reason: undefined,
          };
          tools[tool.callId] = tool;
          parts.push({ kind: "tool", callId: tool.callId });
        }
      }
    } else if (role === "tool") {
      for (const raw of asArray(message["content"])) {
        const part = asDict(raw);
        const useId = asString(pick(part, "toolUseId", "tool_use_id"));
        const found = Object.values(tools).find((tool) => tool.toolUseId === useId);
        if (part["kind"] === "tool_result" && found !== undefined && found.output === null) {
          const bytes = pick(part, "outputBytes", "output_bytes");
          const output = asString(part["output"]);
          const launches = asArray(part["launches"]).map(asDict).flatMap(one => {
            const index = one["index"], jobId = pick(one, "jobId", "job_id"), sessionId = pick(one, "sessionId", "session_id"), tool = one["tool"];
            return typeof index === "number" && typeof jobId === "string" && typeof sessionId === "string" && typeof tool === "string"
              ? [{ index, jobId, sessionId, tool }] : [];
          });
          tools[found.callId] = { ...found, ...(calls.has(useId) ? {} : { status: pick(part, "isError", "is_error") === true ? "failed" : "succeeded" }), ...(launches.length ? { launches } : {}), output: typeof bytes === "number" ? output + clippedNote(bytes) : output, isError: pick(part, "isError", "is_error") === true, ...(typeof bytes === "number" ? { outputBytes: bytes } : {}) };
        }
      }
    }
  }
  stamp(when);
  const last = parts[parts.length - 1];
  const state = stageOf(item.turn.state);
  const duringCompactions = turnSeparators.filter(
    (separator): separator is Extract<TurnSeparator, { readonly kind: "compacted" }> =>
      separator.kind === "compacted" && separator.placement === "during" && !anchored.has(separator) && !(separator.summaryMessageId != null && placed.get(separator.summaryMessageId) === separator),
  );
  if (failedAtEnd.length > 0) {
    const insertAt = last?.kind === "text" ? parts.length - 1 : parts.length;
    parts.splice(insertAt, 0, ...failedAtEnd.map((error): Part => ({ kind: "compaction", node: null, status: PartStatus.Failed, error })));
    partTimes.splice(insertAt, 0, ...failedAtEnd.map(() => null));
  }
  if (duringCompactions.length > 0) {
    // Place mid-turn compactions before the final answer text (or at the end of work if no final text yet).
    const insertAt = last?.kind === "text" ? parts.length - 1 : parts.length;
    parts.splice(insertAt, 0, ...duringCompactions.map((separator): Part => ({ kind: "compaction", node: null, status: PartStatus.Done, separator })));
    partTimes.splice(insertAt, 0, ...duringCompactions.map(() => null));
  }
  return {
    turnId: item.turn.id,
    ...(olderThan === null ? {} : { older: olderThan }),
    ...(olderThan !== null || (item as { readonly paged?: boolean }).paged === true ? { paged: true } : {}),
    state,
    live: isLive(state),
    userText,
    userMessages,
    attachments,
    trigger: item.turn.trigger ?? null,
    jobId: item.turn.jobId ?? null,
    assignmentResults,
    parts,
    partTimes,
    tools: isTerminal(state) ? settledTools(tools) : tools,
    ...(Object.values(tools).some((tool) => tool.outputBytes !== undefined) ? { clipped: true } : {}),
    streaming: "",
    reasoning: "",
    error: item.turn.errorMessage ?? item.turn.causeMessage ?? null,
    retrying: null,
    usage: usageOf(item.turn),
    model: item.turn.model ?? null,
    harness: item.turn.harness ?? null,
    answerMessageId: state === TurnStage.FinalAnswer && last?.kind === "text" ? answerMessageId : null,
    userMessageId,
    separators: turnSeparators.filter((separator) => !(separator.kind === "compacted" && separator.summaryMessageId != null && placed.get(separator.summaryMessageId) === separator)),
    startedAt: timeOf(item.turn.startedAt),
    endedAt: timeOf(item.turn.endedAt),
    cancelling: item.turn.cancelling,
  };
}

export const toolsOf = (view: TurnView): ToolView[] => view.parts.flatMap((part) => (part.kind === "tool" && view.tools[part.callId] !== undefined ? [view.tools[part.callId]!] : []));
