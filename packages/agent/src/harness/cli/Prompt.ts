
import { AiMessageSchema, OPERATIONS, AiRole, type AiMessage, type AiText } from "@agent-harness/core/Authoring";
import { aiIsNotePart, aiMessageSentText, aiMessageText } from "@agent-harness/core/Authoring";
import { carriesStoredFile, resolveStoredFiles, STORED_FILE_TEXT_CAPABILITIES } from "@agent-harness/core/Authoring";
import { announceAttachments, isCliImage } from "./Attachments";
import type { AiStoredFileRef, IAiFileResolver } from "@agent-harness/core/Authoring";
import { isAiCallError } from "@agent-harness/core/Authoring";
import { multimodalInTextOut } from "@agent-harness/core/Authoring";
import { AiFileMedium } from "@agent-harness/core/Authoring";
import type { AiAgentContext } from "../../records/Context";
import type { IAiHarnessServices } from "../Services";
import { promptTokens } from "@agent-harness/core/Authoring";
import { replayHistoryOf, compactionLimitsOf, type CompactionLimits } from "../../default/compaction/Budget";
import { operationSettings } from "../../records/Settings";
import { DEFAULT_CONTEXT_TOKENS } from "../../default/Defaults";
import { aiAgentContextSentMessages } from "../../records/Context";
import { STEP, compactionsOf, recalledIn, summariesOf } from "../../records/Messages";
import { skillsSuggestedIn } from "../../records/Catalog";
import { recalledText } from "../../records/Recall";
import { aiSkillRender, aiSkillRendersWithoutInputs } from "../../skills/Skill";

import { AI_SYSTEM_REMINDER, aiToldSections, aiTurnNotePart } from "../../TurnNote";

export type CliReplayLimits = {
  readonly contextTokens?: number | null;
  readonly maxPromptTokens?: number | null;
  readonly maxOutputTokens?: number | null;
};

const SPOKEN: ReadonlySet<AiRole> = new Set([AiRole.USER, AiRole.ASSISTANT]);
const NOTE_NAME = /^<note name="([^"]+)">/;

function latestTurnNotes(messages: readonly AiMessage[]): string[] {
  const latest = new Map<string, string>();
  for (const message of messages) {
    if (message.role !== AiRole.USER) {
      continue;
    }
    for (let index = 0; index < message.content.length; index += 1) {
      if (!aiIsNotePart(message, index)) {
        break;
      }
      const part = message.content[index];
      if (part?.kind !== "text") {
        continue;
      }
      const name = NOTE_NAME.exec(part.text)?.[1];
      if (name !== undefined) {
        latest.delete(name);
        latest.set(name, part.text);
      }
    }
  }
  if (latest.has(AI_SYSTEM_REMINDER)) {
    const text = [...aiToldSections(messages, AI_SYSTEM_REMINDER).values()].join("\n");
    latest.set(AI_SYSTEM_REMINDER, aiTurnNotePart({ name: AI_SYSTEM_REMINDER, text, idle: false }));
  }
  return [...latest.values()];
}

export function continuedConversationPrompt(context: AiAgentContext): string {
  const first = context.turn.messages[0];
  if (first === undefined) return "";
  return [...latestTurnNotes([first]), aiMessageSentText(first)].join("\n\n");
}

const ATTACHMENT_LINK = /\[((?:[^\[\]\\\r\n])+(?:\\(?:[[\]\\])\r?\n?)*)\]\((?:image|attachment|agh-attachment|agh-file):([A-Za-z0-9._:-]{1,200})\)/g;

function attachmentNotInlined(ref: AiStoredFileRef, reason: string): AiText {
  return { kind: "text", text: `[attachment ${JSON.stringify(ref.name ?? "file")} was not inlined: ${reason}]` };
}

type ContentPart = AiMessage["content"][number];

function withInlinedTokens(content: readonly ContentPart[], inlined: ReadonlySet<string>): readonly ContentPart[] {
  let changedAny = false;
  const out = content.map((part) => {
    if (part.kind !== "text") return part;
    let changed = false;
    const text = part.text.replace(ATTACHMENT_LINK, (token, label: string, id: string) => {
      if (!inlined.has(id)) return token;
      changed = true;
      return label.replace(/\\([[\]\\])/g, "$1").replace(/[\r\n]+/g, " ");
    });
    if (!changed) return part;
    changedAny = true;
    return { ...part, text };
  });
  return changedAny ? out : content;
}

const imageCapabilities = multimodalInTextOut({
  contextTokens: STORED_FILE_TEXT_CAPABILITIES.input.maxTokens,
  outputTokens: 1,
  modalities: [AiFileMedium.Image],
  limits: { image: { formats: ["image/png", "image/jpeg", "image/webp", "image/gif"] } },
});

export function promptImages(context: AiAgentContext) {
  return (context.turn.messages?.[0]?.content ?? []).flatMap(part =>
    part.kind === "file" && part.source.kind === "bytes" && isCliImage(part)
      ? [{ mimeType: part.mediaType, data: Buffer.from(part.source.data).toString("base64") }]
      : []);
}

export async function nativeSteer(context: AiAgentContext, message: AiMessage, step: IAiHarnessServices, images: boolean) {
  const messages = [message];
  const resolved = await promptContextResolved({ ...context, messages, turn: { ...context.turn, messages } }, step.files, images);
  return { text: continuedConversationPrompt(resolved), images: images ? promptImages(resolved) : [] };
}

/** The context a prompt renders: stored text files are inlined, a copy is built, and the stored messages keep their references. */
export async function promptContextResolved(
  context: AiAgentContext,
  files: IAiFileResolver | null | undefined,
  images = false,
  replay: { readonly replayHistory?: boolean; readonly replayFromMessageId?: string | null } = {},
): Promise<AiAgentContext> {
  return announceAttachments(await resolvedStoredContext(context, files, images, replay), images);
}

async function resolvedStoredContext(
  context: AiAgentContext,
  files: IAiFileResolver | null | undefined,
  images: boolean,
  replay: { readonly replayHistory?: boolean; readonly replayFromMessageId?: string | null },
): Promise<AiAgentContext> {
  const replayHistory = replay.replayHistory ?? replayHistoryOf(context.settings.operations);
  const anchor = replayHistory && replay.replayFromMessageId !== undefined && replay.replayFromMessageId !== null
    ? context.messages.findIndex((message) => message.id === replay.replayFromMessageId)
    : -1;
  const sourceStart = replayHistory ? (anchor < 0 ? 0 : anchor + 1) : context.messages.length - context.turn.messages.length;
  const source = replayHistory ? context.messages.slice(sourceStart) : context.turn.messages;
  if (files === null || files === undefined || !carriesStoredFile(source)) {
    return context;
  }
  const start = source.length - context.turn.messages.length;
  const current = images ? source[start]?.content : undefined;
  const inlined = new Set<string>();
  const safe: IAiFileResolver = {
    async resolve(ref, capabilities) {
      let reason: string;
      try {
        const given = await files.resolve(ref, current?.includes(ref) ? imageCapabilities : capabilities);
        if (!isAiCallError(given)) {
          if (given.kind === "text" || (given.kind === "file" && given.source.kind === "bytes")) {
            inlined.add(ref.source.fileId);
          }
          return given;
        }
        reason = given.message;
      } catch (error) {
        reason = error instanceof Error ? error.message : String(error);
      }
      return attachmentNotInlined(ref, reason);
    },
  };
  const resolved = await resolveStoredFiles(source, safe, STORED_FILE_TEXT_CAPABILITIES);
  if (isAiCallError(resolved)) {
    return context;
  }
  const messages = resolved.messages.map((message) => {
    if (inlined.size === 0) return message;
    const content = withInlinedTokens(message.content, inlined);
    return content === message.content ? message : AiMessageSchema.parse({ ...message, content });
  });
  return {
    ...context,
    messages: [...context.messages.slice(0, sourceStart), ...messages],
    turn: { ...context.turn, messages: messages.slice(start) },
  } as AiAgentContext;
}

export async function steerPrompt(context: AiAgentContext, message: AiMessage, step: IAiHarnessServices): Promise<string> {
  const messages = [message];
  return continuedConversationPromptResolved({ ...context, messages, turn: { ...context.turn, messages } }, step);
}

export async function continuedConversationPromptResolved(
  context: AiAgentContext,
  services: Pick<IAiHarnessServices, "files">,
): Promise<string> {
  return continuedConversationPrompt(await promptContextResolved(context, services.files));
}

export async function conversationPromptResolved(
  context: AiAgentContext,
  services: Pick<IAiHarnessServices, "files">,
  limits?: CliReplayLimits,
  options: { readonly replayHistory?: boolean; readonly replayFromMessageId?: string | null } = {},
): Promise<string> {
  return conversationPrompt(await promptContextResolved(context, services.files, false, options), limits, options);
}

function inlineSkillTexts(context: AiAgentContext): string[] {
  const texts: string[] = [];
  for (const skill of context.skills ?? []) {
    if (skill.disableModelInvocation || skill.loading === "on_demand" || !aiSkillRendersWithoutInputs(skill)) {
      continue;
    }
    const rendered = aiSkillRender(skill);
    if (rendered) {
      texts.push(rendered);
    }
  }
  return texts;
}

const HISTORY_HEADER = "The conversation so far:\n";
const omission = (count: number): string => `(${count} earlier messages are left out: too long to repeat)\n`;

/** The parts of the prompt around the history, which goes in at `historyAt`. */
function requestParts(context: AiAgentContext): { readonly parts: string[]; readonly historyAt: number } {
  const parts: string[] = [];
  const instructions = [
    ...(context.system !== null && aiMessageText(context.system) ? [aiMessageText(context.system)] : []),
    ...inlineSkillTexts(context),
  ].join("\n\n");
  if (instructions) {
    parts.push(`Instructions:\n${instructions}`);
  }
  const historyAt = parts.length;
  const recalled = recalledIn(context.turn.messages);
  if (recalled !== null && recalled.facts.length > 0) {
    parts.push(recalledText(recalled.facts));
  }
  const suggested = skillsSuggestedIn(context.turn.messages)?.text;
  if (suggested) {
    parts.push(suggested);
  }
  const first = context.turn.messages[0];
  const inTurn = new Set(context.turn.messages.map((m) => m.id));
  // Notes are read from the whole transcript: a compaction covers messages, not what the model was last told.
  const earlier = context.messages.filter((m) => m.role !== STEP && (m.id === null || !inTurn.has(m.id)));
  const notes = latestTurnNotes([...earlier, ...(first !== undefined ? [first] : [])]);
  if (notes.length > 0) {
    parts.push(notes.join("\n\n"));
  }
  parts.push(first !== undefined ? aiMessageSentText(first) : "");
  return { parts, historyAt };
}

/**
 * How a message is replayed, or null when it is not: only what was said. A compact block is replayed as it is, also
 * one that the running turn made.
 */
function replayLine(message: AiMessage, summaries: ReadonlySet<string>): string | null {
  if (!SPOKEN.has(message.role) || !aiMessageSentText(message)) return null;
  if (message.id !== null && summaries.has(message.id)) return aiMessageSentText(message);
  return `${message.role === AiRole.USER ? "User" : "Assistant"}: ${aiMessageSentText(message)}`;
}

/** The earlier conversation as it is replayed, oldest first. */
function replayedLines(context: AiAgentContext, replayFromMessageId: string | null = null): { readonly text: string; readonly block: boolean }[] {
  const inTurn = new Set(context.turn.messages.map((m) => m.id));
  const summarized = summariesOf(context.messages);
  const summaries = new Set(summarized.keys());
  const indexById = new Map(context.messages.flatMap((message, index) => message.id === null ? [] : [[message.id, index] as const]));
  const coveredStartBySummary = new Map<string, number>();
  for (const [id, summary] of summarized) {
    const covered = summary.covers.map((messageId) => indexById.get(messageId)).filter((index): index is number => index !== undefined);
    if (covered.length > 0) coveredStartBySummary.set(id, Math.min(...covered));
  }
  for (const compacted of compactionsOf(context.messages)) {
    if (compacted.activeSummaryId === null) continue;
    const covered = compacted.covers.map((messageId) => indexById.get(messageId)).filter((index): index is number => index !== undefined);
    if (covered.length > 0) coveredStartBySummary.set(compacted.activeSummaryId, Math.min(...covered));
  }
  const anchor = replayFromMessageId === null ? -1 : indexById.get(replayFromMessageId) ?? -1;
  const positionOf = (message: AiMessage): number => message.id === null
    ? -1
    : indexById.get(message.id) ?? coveredStartBySummary.get(message.id) ?? -1;
  return aiAgentContextSentMessages(context)
    .filter((m) => (anchor < 0 || positionOf(m) > anchor) && (m.id === null || !inTurn.has(m.id) || summaries.has(m.id)))
    .flatMap((m) => {
      const text = replayLine(m, summaries);
      return text === null ? [] : [{ text, block: m.id !== null && summaries.has(m.id) }];
    });
}

/** The compaction limits of the harness's model: the same trigger rules as the loop. */
function replayLimits(context: AiAgentContext, limits: CliReplayLimits | undefined): CompactionLimits {
  const declared = [limits?.contextTokens, limits?.maxPromptTokens].filter((value): value is number => value !== undefined && value !== null);
  const window = declared.length === 0 ? DEFAULT_CONTEXT_TOKENS : Math.min(...declared);
  const reply = limits?.maxOutputTokens ?? context.settings.maxOutputTokens;
  return compactionLimitsOf(operationSettings(context.settings.operations, OPERATIONS["compaction.context"].id).options, window, reply);
}

/**
 * The sizes a compaction of the replayed history works with. A character limit of the harness lowers the trigger, at
 * the characters per token of this history.
 */
export function replaySizes(context: AiAgentContext, limits: CliReplayLimits | undefined, maxInputCharacters = Infinity, replayFromMessageId: string | null = null) {
  const summaries = () => new Set(summariesOf(context.messages).keys());
  const request = requestParts(context).parts.join("\n\n");
  const fixed = promptTokens(request) + promptTokens(HISTORY_HEADER);
  const tokensOf = (lines: readonly string[]): number => lines.reduce((sum, line) => sum + promptTokens(line + "\n"), 0);
  let budget = replayLimits(context, limits);
  const lines = replayedLines(context, replayFromMessageId).map((line) => line.text);
  const characters = lines.reduce((sum, line) => sum + line.length + 1, 0);
  if (characters > 0 && request.length + HISTORY_HEADER.length + characters > maxInputCharacters) {
    const room = Math.max(0, maxInputCharacters - request.length - HISTORY_HEADER.length);
    const most = Math.max(1, fixed + Math.floor((room * tokensOf(lines)) / characters));
    budget = { ...budget, trigger: Math.min(budget.trigger, most), hardLimit: Math.min(budget.hardLimit, most) };
  }
  return {
    limits: budget,
    fixedTokens: fixed,
    sizeOf: (of: AiAgentContext): number => fixed + tokensOf(replayedLines(of, replayFromMessageId).map((line) => line.text)),
    recentCounter: (messages: readonly AiMessage[]): number => {
      const shown = summaries();
      return tokensOf(messages.flatMap((message) => replayLine(message, shown) ?? []));
    },
  };
}

export function conversationPrompt(
  context: AiAgentContext,
  limits?: CliReplayLimits,
  { replayHistory = replayHistoryOf(context.settings.operations), maxInputCharacters = Infinity, replayFromMessageId = null }: {
    readonly replayHistory?: boolean;
    readonly maxInputCharacters?: number;
    readonly replayFromMessageId?: string | null;
  } = {},
): string {
  const { parts, historyAt } = requestParts(context);
  const prompt = parts.join("\n\n");
  if (!replayHistory || prompt.length >= maxInputCharacters) return prompt;

  const said = replayedLines(context, replayFromMessageId);
  if (said.length > 0) {
    const header = HISTORY_HEADER;
    const framing = promptTokens(header + omission(said.length) + "\n\n");
    // What a compaction could not bring under the hard limit, or with compaction off: the oldest messages are left out.
    let room = replayLimits(context, limits).hardLimit - promptTokens(prompt) - framing;
    if (room < 0) return prompt;
    // The current input already includes instructions, skills, recall and notes.
    // Inserting history adds one blank-line separator and possibly an omission notice.
    const available = maxInputCharacters - prompt.length - header.length - 2;
    let used = 0;
    const taken = new Set<number>();
    const take = (index: number): boolean => {
      const line = said[index]!;
      const next = used + line.text.length + (taken.size ? 1 : 0);
      if (next + (index > 0 ? omission(index).length : 0) > available) return false;
      const cost = promptTokens(line.text + "\n");
      if (cost > room) return false;
      room -= cost;
      used = next;
      taken.add(index);
      return true;
    };
    // A compact block stands for everything before it, so it is kept first; then the newest messages.
    said.forEach((line, index) => {
      if (line.block) take(index);
    });
    for (let index = said.length - 1; index >= 0; index -= 1) {
      if (!said[index]!.block && !take(index)) break;
    }
    const kept = said.filter((_line, index) => taken.has(index)).map((line) => line.text);
    const omitted = said.length - kept.length;
    if (omitted && used + omission(omitted).length > available) return prompt;
    parts.splice(historyAt, 0, `${header}${omitted > 0 ? omission(omitted) : ""}${kept.join("\n")}`);
  }
  return parts.join("\n\n");
}
