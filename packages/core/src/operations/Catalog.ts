import { z } from "zod";

import type { AiCallError } from "../Errors";
import { isAiCallError } from "../generation/Result";
import { shown } from "../Truncate";
import { structured } from "./Call";
import type { AiOperationOptions } from "./Call";
import { neutral } from "./Inputs";
import { CATALOG_SELECT_PROMPT, systemOf } from "./Prompts";
import { AiCatalogSelectionSchema } from "./Results";
import type { AiCatalogSelection } from "./Results";
import { OPERATIONS } from "./Names";
import { refused } from "./Support";
import { AiErrorCode } from "../ErrorCodes";

/**
 * `catalogSelect`: which of the skills and tools that are not loaded yet a request may need.
 *
 * The request, the last few messages and the catalog go in the user message as data (each entry one JSON line); the answer
 * is names only, and a name that is not one of the entries given is **dropped**, never an error: the check can only choose
 * from what it was shown. Choosing none is an answer.
 */

/** Of one description the model is shown. */
export const CATALOG_SELECT_DESCRIPTION_CHARS = 500;

export type SelectableTool = { readonly server: string; readonly name: string; readonly description: string };
export type SelectableSkill = { readonly name: string; readonly description: string };

const SelectionShape = z.object({
  skills: z.array(z.string()).default(() => []),
  tools: z.array(z.object({ server: z.string(), name: z.string() })).default(() => []),
  reason: z.string().default(""),
});

export type CatalogSelectOptions = AiOperationOptions & {
  /** The unloaded tools: `server` and `name` as the catalog lists them (the name without the server). */
  readonly tools: readonly SelectableTool[];
  readonly skills: readonly SelectableSkill[];
  /** Names already loaded (registry names), so the model does not ask for them again. */
  readonly loaded?: readonly string[];
  /** The last few messages, as text, oldest first. */
  readonly recent?: readonly string[];
  readonly guidance?: string;
};

/** The skills and tools, among those given, that `request` may need. */
export async function catalogSelect(
  address: string,
  request: string,
  options: CatalogSelectOptions,
): Promise<AiCatalogSelection | AiCallError> {
  if (!request.trim()) {
    return refused(AiErrorCode.InvalidRequest, "there is no request to choose for");
  }
  if (options.tools.length === 0 && options.skills.length === 0) {
    return refused(AiErrorCode.InvalidRequest, "there is nothing in the catalog to choose from");
  }
  const guidance = options.guidance ?? "";
  const system = systemOf(options.prompt, CATALOG_SELECT_PROMPT, { guidance: guidance ? ` ${guidance}` : "" });
  if (isAiCallError(system)) {
    return system;
  }
  const clean = (text: string): string => neutral(options.redact ? options.redact(text) : text);
  const recent = options.recent ?? [];
  const loaded = options.loaded ?? [];
  const parts = [`<request>\n${clean(request)}\n</request>`];
  if (recent.length > 0) {
    parts.push(`<recent>\n${recent.map(clean).join("\n")}\n</recent>`);
  }
  const described = (description: string): string => neutral(shown(description, CATALOG_SELECT_DESCRIPTION_CHARS));
  parts.push(
    `<tools>\n${options.tools.map((tool) => JSON.stringify({ server: tool.server, name: tool.name, description: described(tool.description) })).join("\n")}\n</tools>`,
    `<skills>\n${options.skills.map((skill) => JSON.stringify({ name: skill.name, description: described(skill.description) })).join("\n")}\n</skills>`,
  );
  if (loaded.length > 0) {
    parts.push(`<loaded>\n${loaded.join("\n")}\n</loaded>`);
  }
  const answered = await structured(address, parts.join("\n\n"), SelectionShape, {
    system,
    defaults: OPERATIONS["catalogue.select"].defaults,
    client: options.client,
    caller: options.caller,
    stop: options.stop,
    settings: options.settings,
  });
  if (isAiCallError(answered)) {
    return answered;
  }
  const toolKeys = new Set(options.tools.map((tool) => `${tool.server}\u0000${tool.name}`));
  const skillNames = new Set(options.skills.map((skill) => skill.name));
  const seen = new Set<string>();
  const tools = answered.value.tools.filter((tool) => {
    const key = `${tool.server}\u0000${tool.name}`;
    if (!toolKeys.has(key) || seen.has(key)) {
      return false;
    }
    seen.add(key);
    return true;
  });
  const skills = [...new Set(answered.value.skills.filter((name) => skillNames.has(name)))];
  return AiCatalogSelectionSchema.parse({
    skills,
    tools,
    reason: answered.value.reason,
    usage: answered.usage,
    address: answered.address,
    caller: options.caller ?? null,
  });
}
