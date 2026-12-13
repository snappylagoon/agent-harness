import { z } from "zod";

import type { AiCallError } from "../Errors";
import { isAiCallError } from "../generation/Result";
import { repr } from "../Base";
import { structured } from "./Call";
import type { AiOperationOptions } from "./Call";
import { shown } from "../Truncate";
import { idOf, neutral } from "./Inputs";
import { MEMORY_RECALL_PROMPT, systemOf } from "./Prompts";
import { AiRecallChoiceSchema } from "./Results";
import type { AiRecallChoice } from "./Results";
import { OPERATIONS } from "./Names";
import { refused } from "./Support";
import { AiErrorCode } from "../ErrorCodes";

/**
 * `memoryRecall`: which of some kept facts are worth adding to what a model is about to be asked.
 *
 * The judge of recall. Similarity says a fact is about the same thing as a request; this says whether it helps answer
 * it. The request and the facts go in the user message as data (each fact by its id, kind and statement, one JSON
 * string each), and the answer is **ids only**: a fact cannot instruct the judge, and nothing it says reaches the
 * answer but its id.
 */

/** Of one fact the judge is shown, unless the caller says otherwise. */
export const STATEMENT_CHARS = 500;

const IdsShape = z.object({ ids: z.array(z.string()).default(() => []) });

/** A kept fact as the judge is given it: `[id, kind, statement]`. */
export type KeptFact = readonly [id: string, kind: string, statement: string];

/**
 * The ids, among `facts`, worth adding to what is asked for `request`, in the order the facts were given. Choosing none
 * is an answer. An id that is not one of them is a wrong answer: the model is asked once to correct it, then the call
 * is an error.
 */
export async function memoryRecall(
  address: string,
  request: string,
  facts: readonly KeptFact[],
  options: AiOperationOptions & {
    readonly guidance?: string;
    /** The most of one statement shown; the rest is marked as not shown (default `STATEMENT_CHARS`). */
    readonly statementChars?: number;
  } = {},
): Promise<AiRecallChoice | AiCallError> {
  if (!request.trim()) {
    return refused(AiErrorCode.InvalidRequest, "there is no request to judge the facts against");
  }
  if (facts.length === 0) {
    return refused(AiErrorCode.InvalidRequest, "there are no facts to judge");
  }
  const known = facts.map(([id]) => id);
  if (new Set(known).size !== known.length) {
    return refused(AiErrorCode.InvalidRequest, "each fact has an id of its own");
  }
  const guidance = options.guidance ?? "";
  const system = systemOf(options.prompt, MEMORY_RECALL_PROMPT, { guidance: guidance ? ` ${guidance}` : "" });
  if (isAiCallError(system)) {
    return system;
  }
  const knownIds = new Set(known);
  const redact = options.redact;
  const clean = (text: string): string => neutral(redact ? redact(text) : text);
  const lines = facts.map(([id, kind, statement]) =>
    JSON.stringify({ id, kind, statement: clean(shown(statement, options.statementChars ?? STATEMENT_CHARS)) }),
  );
  const user = `<request>\n${clean(request)}\n</request>\n\n<facts>\n${lines.join("\n")}\n</facts>`;
  const answered = await structured(address, user, IdsShape, {
    system,
    defaults: OPERATIONS["memory.recall"].defaults,
    client: options.client,
    check: (found) => {
      const unknown = found.ids.filter((id) => idOf(id, knownIds) === null);
      return unknown.length > 0 ? `${repr(unknown)} are not ids of the facts given` : null;
    },
    caller: options.caller,
    stop: options.stop,
    settings: options.settings,
  });
  if (isAiCallError(answered)) {
    return answered;
  }
  const chosen = new Set(answered.value.ids.map((id) => idOf(id, knownIds)));
  return AiRecallChoiceSchema.parse({
    ids: known.filter((id) => chosen.has(id)),
    usage: answered.usage,
    address: answered.address,
    caller: options.caller ?? null,
  });
}
