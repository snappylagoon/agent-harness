
import { AiStopReason } from "@agent-harness/core/generation/index";
import { condition } from "../engine/Conditions";
import { aiMoveAnswer, aiMoveLastGeneration } from "../engine/Move";
import type { AiMove } from "../engine/Move";
import { aiMessageText } from "@agent-harness/core/Messages";

export function isFinal(stopReason: AiStopReason, text: string): boolean {
  if (stopReason === AiStopReason.Refusal) {
    return true;
  }
  return (stopReason === AiStopReason.EndTurn || stopReason === AiStopReason.StopSequence) && text.trim() !== "";
}

export const isFinalAnswer = condition("the answer is final", (move: AiMove): boolean => {
  const generated = aiMoveLastGeneration(move);
  const answer = aiMoveAnswer(move);
  return generated !== null && answer !== null && isFinal(generated.stopReason, aiMessageText(answer));
});
