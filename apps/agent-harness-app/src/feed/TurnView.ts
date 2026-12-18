import type { MethodResult } from "@agent-harness/client-sdk";

import { asArray, asDict, asString, pick } from "../lib/Json";
import type { Dict } from "../lib/Json";
import { QUESTION_TOOL } from "../features/chat/ComposerContextMenuAsk";
import { inlineParts, readResult, reasoningOf, skillsOf, textOf, toolStatusOf } from "./Reducer";
import { parseDelegateResults } from "@agent-harness/client-sdk";
import type { DelegateResult, LiveTurn, Part, SkillLoad, SkillToolsCheck, ToolView, TurnSeparator, Usage } from "./Reducer";
import { TurnStage, isLive, stageOf } from "./TurnStage";
import { attachmentsOf } from "../features/attachments/MessageAttachments";
import type { MessageAttachment, UserMessageView } from "../features/attachments/MessageAttachments";

// What the chat renders for one turn: the same shape whether it comes from the stored transcript or from the live feed, so a turn
// looks the same while it runs and after it is stored.

export type TurnView = {
  readonly turnId: string;
  readonly state: TurnStage;
  readonly live: boolean;
  /** What the person said: the first user message without its result blocks, "" for a turn a delegate's result started. */
  readonly userText: string;
  readonly userMessages: readonly UserMessageView[];
  /** The files of the agent's own message(s) of the turn (the model's `file` parts), shown in the same row as a person's. */
  readonly attachments: readonly MessageAttachment[];
  /** What started the turn when it was not a person's message (`job_result`); null for a person's. */
  readonly trigger: string | null;
  readonly jobId: string | null;
  /** The delegate results of every user message of the turn, in order (shown as cards, not as a bubble). */
  readonly delegateResults: readonly DelegateResult[];
  readonly parts: readonly Part[];
  readonly tools: Readonly<Record<string, ToolView>>;
  /** Text still arriving. */
  readonly streaming: string;
  readonly reasoning: string;
  readonly error: string | null;
  readonly retrying: string | null;
  readonly usage: Usage | null;
  /** The model address that answered the turn (`<provider>:<model>`), or null when the engine did not record it. */
  readonly model: string | null;
  /** The harness that ran the turn (`internal`, `codex`, `antigravity`, `claude_code`, `grok`), or null when not recorded. */
  readonly harness?: string | null;
  /** The message a branch starts from: the assistant message that ended the turn. */
  readonly answerMessageId: string | null;
  /** The user message of the turn (what edit-and-regenerate replaces). */
  readonly userMessageId: string | null;
  /** The dividers drawn above the turn: what changed since the previous turn. Never part of the conversation. */
  readonly separators: readonly TurnSeparator[];
  /** The `skill.loaded` rows: live feed only, empty for a stored turn. */
  readonly skillLoads: readonly SkillLoad[];
  /** The `skill.tools_checked` rows: live feed only, empty for a stored turn. */
  readonly skillChecks: readonly SkillToolsCheck[];
  /** When the turn began and ended, in epoch ms: a stored turn from its `startedAt` and `endedAt`, a live one from the feed. Missing for a view built without a clock. */
  readonly startedAt?: number | null;
  readonly endedAt?: number | null;
};

export type TranscriptTurn = MethodResult<"sessions.transcript">["items"][number];

/** The turn as the live feed has built it so far. */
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
    streaming: live.streaming,
    reasoning: live.reasoning,
    error: live.error,
    retrying: live.retrying,
    usage: live.usage,
    model: live.model,
    answerMessageId: null,
    userMessageId: null,
    separators: live.separators,
    skillLoads: live.skillLoads,
    skillChecks: live.skillChecks,
    startedAt: live.startedAt,
    endedAt: live.endedAt,
  };
}

const timeOf = (stamp: string | null): number | null => (stamp === null || Number.isNaN(Date.parse(stamp)) ? null : Date.parse(stamp));

const usageOf = (turn: TranscriptTurn["turn"]): Usage | null =>
  turn.inputTokens + turn.outputTokens === 0 && turn.costUsd === null
    ? null
    : { inputTokens: turn.inputTokens, outputTokens: turn.outputTokens, cacheReadTokens: turn.cacheReadTokens, cacheWriteTokens: turn.cacheWriteTokens, costUsd: turn.costUsd === null ? null : String(turn.costUsd) };

/** The turn as stored: messages in order, tool calls matched to the `tool_use` parts that asked for them. */
export function viewOfTranscript(item: TranscriptTurn): TurnView {
  const calls = new Map<string, ToolView>();
  for (const stored of item.toolCalls) {
    const call = asDict(stored.call);
    const result = readResult(call["result"]);
    const error = asDict(call["error"]);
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
  for (const stored of messages) {
    const message = stored.message as unknown as Dict;
    const role = message["role"];
    if (role === "user") {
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
          tools[found.callId] = { ...found, output: asString(part["output"]), isError: pick(part, "isError", "is_error") === true };
        }
      }
    }
  }
  // A turn that did not end with an assistant text has no answer to branch from.
  const last = parts[parts.length - 1];
  const state = stageOf(item.turn.state);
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
    tools,
    streaming: "",
    reasoning: "",
    error: item.turn.errorMessage ?? item.turn.causeMessage ?? null,
    retrying: null,
    usage: usageOf(item.turn),
    model: item.turn.model ?? null,
    harness: item.turn.harness ?? null,
    answerMessageId: state === TurnStage.FinalAnswer && last?.kind === "text" ? answerMessageId : null,
    userMessageId,
    separators: item.separators,
    skillLoads: [],
    skillChecks: [],
    startedAt: timeOf(item.turn.startedAt),
    endedAt: timeOf(item.turn.endedAt),
  };
}

/** The tools of a turn in the order they were asked, for a count or a summary line. */
export const toolsOf = (view: TurnView): ToolView[] => view.parts.flatMap((part) => (part.kind === "tool" && view.tools[part.callId] !== undefined ? [view.tools[part.callId]!] : []));
