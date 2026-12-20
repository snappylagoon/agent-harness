
import { AiRole, aiIsNotePart, aiMessageSentText, aiMessageText, type AiMessage } from "@agent-harness/core";
import type { AiAgentContext } from "../../records/Context";
import { roughTextTokens } from "@agent-harness/core/Tokens";
import { aiAgentContextSentMessages } from "../../records/Context";
import { recalledIn, summariesOf } from "../../records/Messages";
import { recalledText } from "../../records/Recall";
import { aiSkillRender, aiSkillRendersWithoutInputs } from "../../skills/Skill";

export const REPLAY_TOKENS = 60_000;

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

export function conversationPrompt(context: AiAgentContext): string {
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
  const said = before
    .filter((m) => aiMessageSentText(m) && SPOKEN.has(m.role))
    .map((m) => {
      const summary = m.id !== null && summaries.has(m.id);
      return { summary, line: summary ? aiMessageSentText(m) : `${m.role === AiRole.USER ? "User" : "Assistant"}: ${aiMessageSentText(m)}` };
    });
  const kept: string[] = [];
  let room = REPLAY_TOKENS;
  for (const one of [...said].reverse()) {
    const cost = roughTextTokens(one.line);
    if (!one.summary && cost > room) {
      break;
    }
    room -= cost;
    kept.unshift(one.line);
  }
  if (said.length > 0) {
    const omitted = said.length - kept.length;
    const note = omitted > 0 ? `(${omitted} earlier messages are left out: too long to repeat)\n` : "";
    parts.push(`The conversation so far:\n${note}${kept.join("\n")}`);
  }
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
  return parts.join("\n\n");
}
