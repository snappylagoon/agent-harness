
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
import { operationSettings } from "../../records/Settings";
import { compactionBudget, OVER_RATIO } from "../../default/Defaults";
import { aiAgentContextSentMessages } from "../../records/Context";
import { recalledIn, summariesOf } from "../../records/Messages";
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
): Promise<AiAgentContext> {
  return announceAttachments(await resolvedStoredContext(context, files, images), images);
}

async function resolvedStoredContext(
  context: AiAgentContext,
  files: IAiFileResolver | null | undefined,
  images: boolean,
): Promise<AiAgentContext> {
  if (files === null || files === undefined || !carriesStoredFile(context.messages)) {
    return context;
  }
  const start = context.messages.length - context.turn.messages.length;
  const current = images ? context.messages[start]?.content : undefined;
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
  const resolved = await resolveStoredFiles(context.messages, safe, STORED_FILE_TEXT_CAPABILITIES);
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
    messages,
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
  options: { readonly replayHistory?: boolean } = {},
): Promise<string> {
  return conversationPrompt(await promptContextResolved(context, services.files), limits, options);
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

export function conversationPrompt(
  context: AiAgentContext,
  limits?: CliReplayLimits,
  { replayHistory = true, maxInputCharacters = Infinity }: {
    readonly replayHistory?: boolean;
    readonly maxInputCharacters?: number;
  } = {},
): string {
  const parts: string[] = [];
  const instructions = [
    ...(context.system !== null && aiMessageText(context.system) ? [aiMessageText(context.system)] : []),
    ...inlineSkillTexts(context),
  ].join("\n\n");
  if (instructions) {
    parts.push(`Instructions:\n${instructions}`);
  }
  const inTurn = new Set(context.turn.messages.map((m) => m.id));
  const summaries = new Set(summariesOf(context.messages).keys());
  const before = aiAgentContextSentMessages(context).filter((m) => m.id === null || !inTurn.has(m.id));
  const historyAt = parts.length;
  const recalled = recalledIn(context.turn.messages);
  if (recalled !== null && recalled.facts.length > 0) {
    parts.push(recalledText(recalled.facts));
  }
  const first = context.turn.messages[0];
  const notes = latestTurnNotes([...before, ...(first !== undefined ? [first] : [])]);
  if (notes.length > 0) {
    parts.push(notes.join("\n\n"));
  }
  parts.push(first !== undefined ? aiMessageSentText(first) : "");
  const prompt = parts.join("\n\n");
  if (!replayHistory || prompt.length >= maxInputCharacters) return prompt;

  const said = before
    .filter((message) => SPOKEN.has(message.role) && aiMessageSentText(message))
    .map((message) => message.id !== null && summaries.has(message.id)
      ? aiMessageSentText(message)
      : `${message.role === AiRole.USER ? "User" : "Assistant"}: ${aiMessageSentText(message)}`);
  if (said.length > 0) {
    const header = "The conversation so far:\n";
    const omission = (count: number): string => `(${count} earlier messages are left out: too long to repeat)\n`;
    const output = limits?.maxOutputTokens ?? context.settings.maxOutputTokens;
    const window = limits?.contextTokens;
    const promptLimit = limits?.maxPromptTokens;
    const options = operationSettings(context.settings.operations, OPERATIONS["compaction.context"].id).options;
    const ratio = options.over_ratio ?? OVER_RATIO;
    const budget = compactionBudget(window, promptLimit, output, ratio, options.summarize_over_tokens);
    // Replay can omit every old message when the reply needs most of the window.
    const promptBudget = window == null ? budget : Math.min(budget, Math.floor((window - output) * ratio));
    const framing = promptTokens(header + omission(said.length) + "\n\n");
    let room = promptBudget - promptTokens(prompt) - framing;
    if (room < 0) return prompt;
    // The current input already includes instructions, skills, recall and notes.
    // Inserting history adds one blank-line separator and possibly an omission notice.
    const available = maxInputCharacters - prompt.length - header.length - 2;
    let used = 0;
    const kept: string[] = [];
    for (let index = said.length - 1; index >= 0; index -= 1) {
      const line = said[index]!;
      const next = used + line.length + (kept.length ? 1 : 0);
      if (next + (index > 0 ? omission(index).length : 0) > available) break;
      const cost = promptTokens(line + "\n");
      if (cost > room) break;
      room -= cost;
      used = next;
      kept.push(line);
    }
    const omitted = said.length - kept.length;
    if (omitted && used + omission(omitted).length > available) return prompt;
    parts.splice(historyAt, 0, `${header}${omitted > 0 ? omission(omitted) : ""}${kept.reverse().join("\n")}`);
  }
  return parts.join("\n\n");
}
