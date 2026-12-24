
import { AiRole, aiIsNotePart, aiMessageSentText, aiMessageText, type AiMessage } from "@agent-harness/core";
import type { AiAgentContext } from "../../records/Context";
import { roughTextTokens } from "@agent-harness/core/Tokens";
import { OVER_RATIO } from "../../default/Defaults";
import { aiAgentContextSentMessages } from "../../records/Context";
import { recalledIn, summariesOf } from "../../records/Messages";
import { recalledText } from "../../records/Recall";
import { aiSkillRender, aiSkillRendersWithoutInputs } from "../../skills/Skill";

import { AI_SYSTEM_REMINDER, aiToldSections, aiTurnNotePart } from "../../TurnNote";

const UNKNOWN_MODEL_REPLAY_TOKENS = 60_000;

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
  { replayHistory = true }: { readonly replayHistory?: boolean } = {},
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
  if (!replayHistory) return prompt;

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
    const inputAllowance = window == null
      ? (promptLimit == null ? null : promptLimit - output)
      : Math.min(window - output, promptLimit ?? Infinity);
    const promptBudget = inputAllowance === null ? null : Math.floor(inputAllowance * OVER_RATIO);
    const framing = roughTextTokens(header + omission(said.length) + "\n\n");
    let room = promptBudget === null ? UNKNOWN_MODEL_REPLAY_TOKENS : promptBudget - roughTextTokens(prompt) - framing;
    if (room < 0) return prompt;
    const kept: string[] = [];
    for (let index = said.length - 1; index >= 0; index -= 1) {
      const line = said[index]!;
      const cost = roughTextTokens(line + "\n");
      if (cost > room) break;
      room -= cost;
      kept.push(line);
    }
    const omitted = said.length - kept.length;
    parts.splice(historyAt, 0, `${header}${omitted > 0 ? omission(omitted) : ""}${kept.reverse().join("\n")}`);
  }
  return parts.join("\n\n");
}
