import type { MethodResult } from "@agent-harness/client-sdk";
import { CONTEXT_COMPACTED_EXTENSION, REPAIR_REQUESTED_EXTENSION, SUMMARIZED_EXTENSION, SUMMARY_FAILED_EXTENSION } from "@agent-harness/protocol/TranscriptMessages";

import { asArray, asDict, asString, pick } from "../lib/Json";
import type { Dict } from "../lib/Json";
import { QUESTION_TOOL } from "../features/chat/ComposerContextMenuAsk";
import { inlineParts, readResult, reasoningOf, skillsOf, streamingTextOf, textOf, toolStatusOf } from "./Reducer";
import { parseDelegateResults } from "@agent-harness/client-sdk";
import { CompactionStatus } from "./Reducer";
import type { DelegateResult, LiveTurn, Part, ToolView, TurnSeparator, Usage } from "./Reducer";
import { TurnStage, isLive, stageOf } from "./TurnStage";
import { attachmentsOf } from "../features/attachments/MessageAttachments";
import type { MessageAttachment, UserMessageView } from "../features/attachments/MessageAttachments";


export type TurnView = {
  readonly turnId: string;
  /** A tool result in this view is clipped: the whole turn is read (`turns.get`) when a work drawer of it opens. */
  readonly clipped?: boolean;
  readonly state: TurnStage;
  readonly live: boolean;
  readonly userText: string;
  readonly userMessages: readonly UserMessageView[];
  readonly attachments: readonly MessageAttachment[];
  readonly trigger: string | null;
  readonly jobId: string | null;
  readonly delegateResults: readonly DelegateResult[];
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

export function viewOfLive(live: LiveTurn, turnId: string): TurnView {
  return {
    turnId: live.turnId ?? turnId,
    state: live.state ?? TurnStage.Running,
    live: isLive(live.state ?? TurnStage.Running, live.ended),
    userText: live.userText,
    userMessages: live.userMessages,
    attachments: live.attachments,
    trigger: live.trigger,
    jobId: live.jobId,
    delegateResults: live.delegateResults,
    parts: live.parts,
    tools: live.tools,
    streaming: streamingTextOf(live),
    reasoning: live.reasoning,
    error: live.error,
    retrying: live.retrying,
    usage: live.usage,
    model: live.model,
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

/**
 * A stage 1 or 2 compaction and a stage 3 one without a summary message id have a separator in the turn's snapshot but no
 * link to a place in the transcript. The step record written when it happened is that place. A `context_compacted` record
 * names its token counts, so it claims the separator with the same counts. A `summarized` record whose summary message
 * is no separator's anchor claims the next separator still free, in the order they were made. A separator no record
 * claims stays unplaced (the caller puts it before the answer).
 */
function claimSeparators(
  messages: readonly { readonly message: unknown }[],
  free: readonly CompactedSeparator[],
  placed: ReadonlyMap<string, CompactedSeparator>,
): Map<object, CompactedSeparator> {
  const claimed = new Map<object, CompactedSeparator>();
  const taken = new Set<CompactedSeparator>();
  const records: { readonly raw: object; readonly record: Dict }[] = [];
  for (const { message } of messages) {
    const step = message as unknown as Dict;
    if ((step["role"] as string) !== "step") continue;
    for (const raw of asArray(step["content"])) {
      const record = asDict(raw);
      if (record["kind"] === "extension") records.push({ raw: raw as object, record });
    }
  }
  for (const { raw, record } of records) {
    if (record["type"] !== CONTEXT_COMPACTED_EXTENSION) continue;
    const before = pick(record, "tokensBefore", "tokens_before");
    const after = pick(record, "tokensAfter", "tokens_after");
    const match = free.find((one) => !taken.has(one) && before != null && (one.tokensBefore ?? null) === before && (one.tokensAfter ?? null) === (after ?? null));
    if (match !== undefined) {
      taken.add(match);
      claimed.set(raw, match);
    }
  }
  const rest = free.filter((one) => !taken.has(one));
  for (const { raw, record } of records) {
    if (record["type"] !== SUMMARIZED_EXTENSION || rest.length === 0) continue;
    if (placed.has(asString(pick(record, "summaryMessageId", "summary_message_id")))) continue;
    claimed.set(raw, rest.shift()!);
  }
  return claimed;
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
      askId: status === "awaiting_approval" ? `${asString(call["name"]) === QUESTION_TOOL ? "ask" : "approve"}:${stored.toolUseId}` : null,
      access: null,
      decidedBy: asString(call["decidedBy"]) || null,
      reason: null,
    });
  }
  const tools: Record<string, ToolView> = {};
  const parts: Part[] = [];
  let userText = "";
  const userMessages: UserMessageView[] = [];
  const attachments: MessageAttachment[] = [];
  let userSeen = false;
  const delegateResults: DelegateResult[] = [];
  let userMessageId: string | null = null;
  let answerMessageId: string | null = null;
  const messages = [...item.messages].sort((a, b) => a.sequence - b.sequence);
  const hidden = new Set<string>();
  for (const { message } of messages) {
    if (message.role !== "step") continue;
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
  const turnSeparators = item.separators ?? [];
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
    if ((role as string) === "step") {
      for (const raw of asArray(message["content"])) {
        const record = asDict(raw);
        if (record["type"] === SUMMARY_FAILED_EXTENSION) {
          parts.push({ kind: "compaction", node: null, status: CompactionStatus.Failed, separator: null });
        } else {
          const match = claimed.get(raw as object);
          if (match !== undefined) {
            anchored.add(match);
            parts.push({ kind: "compaction", node: null, status: CompactionStatus.Done, separator: match });
          }
        }
      }
      continue;
    }
    if (role === "user") {
      const compacted = placed.get(stored.id);
      if (compacted !== undefined) parts.push({ kind: "compaction", node: null, status: CompactionStatus.Done, separator: compacted });
      if (hidden.has(stored.id)) continue;
      const { results, rest } = parseDelegateResults(textOf(message));
      delegateResults.push(...results);
      const said = { messageId: stored.id, text: rest, attachments: attachmentsOf(message), skills: skillsOf(message) };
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
      const thought = reasoningOf(message);
      if (thought !== "") {
        parts.push({ kind: "reasoning", text: thought });
      }
      const text = textOf(message);
      if (text !== "") {
        parts.push({ kind: "text", text });
        answerMessageId = stored.id;
      }
      for (const raw of asArray(message["content"])) {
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
          askId: null,
          access: null,
          decidedBy: null,
          reason: null,
        };
        tools[tool.callId] = tool;
        parts.push({ kind: "tool", callId: tool.callId });
      }
    } else if (role === "tool") {
      for (const raw of asArray(message["content"])) {
        const part = asDict(raw);
        const useId = asString(pick(part, "toolUseId", "tool_use_id"));
        const found = Object.values(tools).find((tool) => tool.toolUseId === useId);
        if (part["kind"] === "tool_result" && found !== undefined && found.output === null) {
          const bytes = pick(part, "outputBytes", "output_bytes");
          const output = asString(part["output"]);
          tools[found.callId] = { ...found, output: typeof bytes === "number" ? output + clippedNote(bytes) : output, isError: pick(part, "isError", "is_error") === true, ...(typeof bytes === "number" ? { outputBytes: bytes } : {}) };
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
  if (duringCompactions.length > 0) {
    // Place mid-turn compactions before the final answer text (or at the end of work if no final text yet).
    const insertAt = last?.kind === "text" ? parts.length - 1 : parts.length;
    parts.splice(insertAt, 0, ...duringCompactions.map((separator): Part => ({ kind: "compaction", node: null, status: CompactionStatus.Done, separator })));
    partTimes.splice(insertAt, 0, ...duringCompactions.map(() => null));
  }
  return {
    turnId: item.turn.id,
    state,
    live: isLive(state),
    userText,
    userMessages,
    attachments,
    trigger: item.turn.trigger ?? null,
    jobId: item.turn.jobId ?? null,
    delegateResults,
    parts,
    partTimes,
    tools,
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
