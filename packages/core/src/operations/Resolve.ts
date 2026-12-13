import { z } from "zod";

import { repr } from "../Base";
import type { AiCallError } from "../Errors";
import { isAiCallError } from "../generation/Result";
import { structured } from "./Call";
import type { AiOperationOptions } from "./Call";
import { shown } from "../Truncate";
import { idOf, neutral } from "./Inputs";
import { MEMORY_RESOLVE_PROMPT, systemOf } from "./Prompts";
import { AiResolutionSchema } from "./Results";
import type { AiResolution } from "./Results";
import { OPERATIONS } from "./Names";
import { refused } from "./Support";
import type { KeptFact } from "./Recall";
import { AiErrorCode } from "../ErrorCodes";

/**
 * `memoryResolve`: how a new fact relates to the kept facts nearest it: the same, an update, a contradiction, or none.
 *
 * The judge of resolution (layer 2 of deduplication). Similarity says two statements are close; it cannot tell a
 * paraphrase from the same sentence with one value changed. The new fact and the kept ones go in the user message as
 * data (each kept fact by its id, kind and statement, one JSON string each), and the answer is **ids only**, grouped by
 * verdict: a fact cannot instruct the judge, and nothing it says reaches the answer but its id.
 */

/** Of one fact the judge is shown, unless the caller says otherwise. */
export const STATEMENT_CHARS = 500;

const VerdictsShape = z.object({
  same: z.array(z.string()).default(() => []),
  updates: z.array(z.string()).default(() => []),
  contradicts: z.array(z.string()).default(() => []),
});

/**
 * How `statement` relates to each of `facts`: the ids it says the same as, updates or contradicts; any other id is a
 * different fact. An id that is not one of them, or one given two verdicts, is a wrong answer: the model is asked once
 * to correct it, then the call is an error.
 */
export async function memoryResolve(
  address: string,
  statement: string,
  facts: readonly KeptFact[],
  options: AiOperationOptions & {
    readonly guidance?: string;
    /** The most of one statement shown; the rest is marked as not shown (default `STATEMENT_CHARS`). */
    readonly statementChars?: number;
  } = {},
): Promise<AiResolution | AiCallError> {
  if (!statement.trim()) {
    return refused(AiErrorCode.InvalidRequest, "there is no new fact to compare");
  }
  if (facts.length === 0) {
    return refused(AiErrorCode.InvalidRequest, "there are no kept facts to compare it with");
  }
  const known = facts.map(([id]) => id);
  if (new Set(known).size !== known.length) {
    return refused(AiErrorCode.InvalidRequest, "each fact has an id of its own");
  }
  const guidance = options.guidance ?? "";
  const system = systemOf(options.prompt, MEMORY_RESOLVE_PROMPT, { guidance: guidance ? ` ${guidance}` : "" });
  if (isAiCallError(system)) {
    return system;
  }
  const knownIds = new Set(known);
  const redact = options.redact;
  const limit = options.statementChars ?? STATEMENT_CHARS;
  const clean = (text: string): string => neutral(redact ? redact(text) : text);
  const lines = facts.map(([id, kind, text]) =>
    JSON.stringify({ id, kind, statement: clean(shown(text, limit)) }),
  );
  const user =
    `<new_fact>\n${clean(shown(statement, limit))}\n</new_fact>\n\n` +
    `<kept_facts>\n${lines.join("\n")}\n</kept_facts>`;
  const answered = await structured(address, user, VerdictsShape, {
    system,
    defaults: OPERATIONS["memory.resolve"].defaults,
    client: options.client,
    check: (found) => {
      const named = [...found.same, ...found.updates, ...found.contradicts];
      const unknown = named.filter((id) => idOf(id, knownIds) === null);
      if (unknown.length > 0) {
        return `${repr(unknown)} are not ids of the kept facts given`;
      }
      const given = named.map((id) => idOf(id, knownIds) ?? id);
      const twice = [...new Set(given.filter((id) => given.filter((other) => other === id).length > 1))].sort();
      if (twice.length > 0) {
        return `${repr(twice)} are given more than one verdict: give each id at most one`;
      }
      return null;
    },
    caller: options.caller,
    stop: options.stop,
    settings: options.settings,
  });
  if (isAiCallError(answered)) {
    return answered;
  }
  const verdicts = answered.value;
  const ordered = (ids: readonly string[]): string[] => {
    const named = new Set(ids.map((id) => idOf(id, knownIds)));
    return known.filter((id) => named.has(id));
  };
  return AiResolutionSchema.parse({
    same: ordered(verdicts.same),
    updates: ordered(verdicts.updates),
    contradicts: ordered(verdicts.contradicts),
    usage: answered.usage,
    address: answered.address,
    caller: options.caller ?? null,
  });
}
