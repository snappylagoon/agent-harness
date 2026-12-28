
import type { AiMessage } from "@agent-harness/core/Authoring";
import type { SessionRun } from "./Run";
import { type AnswerAgainInput, type AnswerAgainOutput, answerAgain } from "./SessionRegeneration";
import type { SessionEnv } from "./Support";

export type EditInput = Omit<AnswerAgainInput, "message"> & {
  readonly message: string | AiMessage;
};

export type EditOutput = AnswerAgainOutput;

export function editAndRegenerate(env: SessionEnv, input: EditInput): SessionRun<EditOutput> {
  return answerAgain(env, input);
}
