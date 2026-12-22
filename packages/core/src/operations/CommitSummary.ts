import { z } from "zod";

import { AiErrorCode } from "../ErrorCodes";
import type { AiCallError } from "../Errors";
import { isAiCallError } from "../generation/Result";
import { structured } from "./Call";
import type { AiOperationOptions } from "./Call";
import type { AiOperationInput } from "./Inputs";
import { OPERATIONS } from "./Names";
import { COMMIT_SUMMARY_PROMPT, systemOf } from "./Prompts";
import { AiCommitSummarySchema } from "./Results";
import type { AiCommitSummary } from "./Results";
import { callerOf, conversationOf, readingOf, refused } from "./Support";

const CommitShape = z.object({ message: z.string() });

export type CommitSummaryOptions = AiOperationOptions & { readonly guidance?: string };

/** Writes a commit message for a diff given as text. */
export async function commitSummary(address: string, input: AiOperationInput, options: CommitSummaryOptions = {}): Promise<AiCommitSummary | AiCallError> {
  const read = conversationOf(input, readingOf(options));
  if (isAiCallError(read)) return read;
  const system = systemOf(options.prompt, COMMIT_SUMMARY_PROMPT, { guidance: options.guidance ? ` ${options.guidance}` : "" });
  if (isAiCallError(system)) return system;
  const who = callerOf([input], options.caller);
  const answered = await structured(address, `<diff>\n${read.text}\n</diff>`, CommitShape, {
    system,
    defaults: OPERATIONS["summaries.commit"].defaults,
    client: options.client,
    unescape: ["message"],
    check: (found) => (found.message.trim() === "" ? "the commit message is empty" : null),
    caller: who,
    stop: options.stop,
    settings: options.settings,
  });
  if (isAiCallError(answered)) return answered;
  const text = answered.value.message.trim();
  if (text === "") return refused(AiErrorCode.InvalidOutput, "the commit message is empty");
  return AiCommitSummarySchema.parse({ text, usage: answered.usage, address: answered.address, caller: who });
}
