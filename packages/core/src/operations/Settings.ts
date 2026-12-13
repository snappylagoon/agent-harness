import type { AiCallError } from "../Errors";
import type { IAiGenerator } from "../Execution";
import { isAiCallError } from "../generation/Result";
import type { AiResolvedTextSettings } from "../generation/Settings";
import { AiParameter, supports, supportsStructuredOutput } from "../models/Capabilities";

/**
 * The generation settings each operation starts from, and how they meet a model.
 *
 * Each operation has defaults chosen for its job: a short output, and where the answer should be stable, a low
 * temperature. They sit in the operations table (`Names.ts`) so they are visible and testable. A caller's setting replaces a default
 * outright. A *default* a model cannot take (`temperature` for a model that takes no sampling knob, an output length
 * above the model's own limit) is left out, because the caller never asked for it; a setting the *caller* gave and the
 * model refuses comes back as the usual `AiCallError`, not a silent drop. Reasoning is left to the model unless asked:
 * a default `off` would be refused by a model that cannot stop reasoning.
 */

/** The knobs of a text call (`maxOutputTokens`, `temperature`, `topP`, `reasoning`, ...), camelCase. */
export type OperationSettings = Readonly<Record<string, unknown>>;

/**
 * Settings the caller gave that a model takes only without a temperature: `topP` (a model takes one of the two), and
 * thinking (a temperature is 1 or none while it thinks).
 */
function excludesTemperature(given: OperationSettings): boolean {
  const reasoning = given.reasoning;
  const thinking = reasoning !== undefined && reasoning !== null && reasoning !== "off";
  return (
    (given.topP !== undefined && given.topP !== null) ||
    thinking ||
    (given.reasoningBudgetTokens !== undefined && given.reasoningBudgetTokens !== null)
  );
}

/**
 * The settings for one call, and whether the model produces structured output natively. `schema` is sent as the
 * `responseFormat` only to a model that does, and only when the caller did not give one.
 */
export async function resolved(
  client: IAiGenerator,
  address: string,
  defaults: OperationSettings,
  given: OperationSettings,
  schema: Readonly<Record<string, unknown>>,
): Promise<{ readonly settings: AiResolvedTextSettings; readonly native: boolean } | AiCallError> {
  const capabilities = await client.capabilities(address);
  if (isAiCallError(capabilities)) {
    return capabilities;
  }
  const values: Record<string, unknown> = {};
  for (const [name, original] of Object.entries(defaults)) {
    let value = original;
    if (name === "temperature" && (!supports(capabilities, AiParameter.Temperature) || excludesTemperature(given))) {
      // A default the model does not take, or the caller's own settings rule out: never the caller's wish.
      continue;
    }
    if (name === "maxOutputTokens" && capabilities.output.maxTokens !== undefined) {
      value = Math.min(value as number, capabilities.output.maxTokens);
    }
    values[name] = value;
  }
  for (const [name, value] of Object.entries(given)) {
    if (value !== undefined) {
      values[name] = value;
    }
  }
  const native = supportsStructuredOutput(capabilities);
  if (native && values.responseFormat === undefined) {
    values.responseFormat = { ...schema };
  }
  const settings = await client.textSettings(address, values);
  if (isAiCallError(settings)) {
    return settings;
  }
  return { settings, native };
}
