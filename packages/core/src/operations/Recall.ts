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


export const STATEMENT_CHARS = 500;

const IdsShape = z.object({ ids: z.array(z.string()).default(() => []) });

export type KeptFact = readonly [id: string, kind: string, statement: string];

export async function memoryRecall(
  address: string,
  request: string,
  facts: readonly KeptFact[],
  options: AiOperationOptions & {
    readonly guidance?: string;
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
