/**
 * Edit: `editAndRegenerate`: replace a turn's user message with a new one, on a new branch (reason `edit`), and answer it.
 * A thin export over `answerAgain` (`SessionRegeneration.ts`): the original turn and its answer stay on the timeline they
 * were on, untouched; the edit is a sibling branch that becomes the session's active one. It streams, like `generate`.
 */

import type { AiMessage } from "@agent-harness/core/Messages";
import type { SessionRun } from "./Run";
import { type AnswerAgainInput, type AnswerAgainOutput, answerAgain } from "./SessionRegeneration";
import type { SessionEnv } from "./Support";

export type EditInput = Omit<AnswerAgainInput, "message"> & {
  /** The new user message. */
  readonly message: string | AiMessage;
};

export type EditOutput = AnswerAgainOutput;

export function editAndRegenerate(env: SessionEnv, input: EditInput): SessionRun<EditOutput> {
  return answerAgain(env, input);
}
