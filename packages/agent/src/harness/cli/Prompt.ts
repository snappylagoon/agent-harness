/**
 * The prompt a CLI is given on stdin: the same for every binding, since a CLI's own loop has no use for ours.
 *
 * The instructions, the conversation before this turn (what was said, not the tool traffic of earlier turns), what was
 * recalled from memory for this turn (its `AiMemoryRecalled` record, as data), and the user's message. Nothing of it is in
 * an argument.
 *
 * The conversation is what the model would be shown (`aiAgentContextSentMessages`), not the raw transcript: a summary a
 * graph wrote in an earlier turn (a session that ran our own loop before and now runs a CLI) stands in for the messages it
 * covers, so the CLI is told the earlier conversation once, not twice. A CLI runs no `Summarize` of ours and compacts its
 * own history, but the replay is rebuilt from our records at every turn; it is bounded (`REPLAY_TOKENS`, the newest
 * messages kept, the summary always) so a long session cannot outgrow the CLI's window by replay alone.
 */

import { AiRole, aiIsNotePart, aiMessageSentText, aiMessageText, type AiMessage } from "@agent-harness/core";
import type { AiAgentContext } from "../../records/Context";
import { roughTextTokens } from "@agent-harness/core/Tokens";
import { aiAgentContextSentMessages } from "../../records/Context";
import { recalledIn, summariesOf } from "../../records/Messages";
import { recalledText } from "../../records/Recall";
import { aiSkillRender, aiSkillRendersWithoutInputs } from "../../skills/Skill";

/** The most the replayed conversation may be (rough tokens): the newest messages that fit. */
export const REPLAY_TOKENS = 60_000;

const SPOKEN: ReadonlySet<AiRole> = new Set([AiRole.USER, AiRole.ASSISTANT]);
const NOTE_NAME = /^<note name="([^"]+)">/;

/** The latest turn note of each name across the conversation (project, git, workspace folders, ...). */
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

/** A resumed CLI already has its history, but still needs this turn's changed notes. */
export function continuedConversationPrompt(context: AiAgentContext): string {
  const first = context.turn.messages[0];
  if (first === undefined) return "";
  return [...latestTurnNotes([first]), aiMessageSentText(first)].join("\n\n");
}

/** Inline skills that belong in the instructions (e.g. the host's `workspace` piece) for CLIs that ignore skill directories. */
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

/** What goes in on stdin: the instructions (and inline skills), the conversation before this turn, what was recalled, active turn notes, and the user's message. */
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
  // newest first; a summary is always kept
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
