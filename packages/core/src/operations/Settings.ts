import type { AiCallError } from "../Errors";
import type { IAiGenerator } from "../Execution";
import { isAiCallError } from "../generation/Result";
import type { AiResolvedTextSettings } from "../generation/Settings";
import { AiParameter, supports, supportsStructuredOutput } from "../models/Capabilities";


export type OperationSettings = Readonly<Record<string, unknown>>;

function excludesTemperature(given: OperationSettings): boolean {
  const reasoning = given.reasoning;
  const thinking = reasoning !== undefined && reasoning !== null && reasoning !== "off";
  return (
    (given.topP !== undefined && given.topP !== null) ||
    thinking ||
    (given.reasoningBudgetTokens !== undefined && given.reasoningBudgetTokens !== null)
  );
}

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
