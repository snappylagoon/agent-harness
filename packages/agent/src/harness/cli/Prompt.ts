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

import { AiRole, aiMessageSentText, aiMessageText } from "@agent-harness/core/Messages";
import type { AiAgentContext } from "../../records/Context";
import { roughTextTokens } from "@agent-harness/core/Tokens";
import { aiAgentContextSentMessages } from "../../records/Context";
import { recalledIn, summariesOf } from "../../records/Messages";
import { recalledText } from "../../records/Recall";

/** The most the replayed conversation may be (rough tokens): the newest messages that fit. */
export const REPLAY_TOKENS = 60_000;

const SPOKEN: ReadonlySet<AiRole> = new Set([AiRole.USER, AiRole.ASSISTANT]);

/** What goes in on stdin: the instructions, the conversation before this turn, what was recalled for it, and the user's message. */
export function conversationPrompt(context: AiAgentContext): string {
  const parts: string[] = [];
  if (context.system !== null && aiMessageText(context.system)) {
    parts.push(`Instructions:\n${aiMessageText(context.system)}`);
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
  parts.push(first !== undefined ? aiMessageSentText(first) : "");
  return parts.join("\n\n");
}
