/** The default loop's own conditions: what only its nodes' vocabulary gives a meaning to. */

import { AiStopReason } from "@agent-harness/core/generation/index";
import { condition } from "../engine/Conditions";
import { aiMoveAnswer, aiMoveLastGeneration } from "../engine/Move";
import type { AiMove } from "../engine/Move";
import { aiMessageText } from "@agent-harness/core/Messages";

/**
 * Whether a generation that stopped for `stopReason` and said `text` ends the turn.
 *
 * | The generation | |
 * |---|---|
 * | `end_turn` or `stop_sequence`, with text | final |
 * | `refusal` | final: the model answering; asking again repeats it until the budget is spent |
 * | `max_tokens`, `context_window`, or no text | not final: another pass |
 *
 * A `content_filter` stop never gets here: `generate` fails it. Nor does `context_window` from a binding that uses the
 * stream assembler, which judges it `context_window_exceeded`. A text answer cut off by `max_tokens` is another pass,
 * bounded by the budget's steps; `generate` logs it and `AiGenerated.stopReason` records it.
 */
export function isFinal(stopReason: AiStopReason, text: string): boolean {
  if (stopReason === AiStopReason.Refusal) {
    return true;
  }
  return (stopReason === AiStopReason.EndTurn || stopReason === AiStopReason.StopSequence) && text.trim() !== "";
}

/**
 * The latest generation ended the turn (`isFinal`). Free: no model call. A pass with no generation yet is not final. This
 * is done-ness, and it is the loop's own contract: a model does not get to decide it.
 */
export const isFinalAnswer = condition("the answer is final", (move: AiMove): boolean => {
  const generated = aiMoveLastGeneration(move);
  const answer = aiMoveAnswer(move);
  return generated !== null && answer !== null && isFinal(generated.stopReason, aiMessageText(answer));
});
