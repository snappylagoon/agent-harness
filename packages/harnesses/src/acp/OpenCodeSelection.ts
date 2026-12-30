import type { HarnessModelRow } from "../availability/Descriptors";
import type { AcpClient } from "./AcpClient";

type Row = Record<string, unknown>;
const row = (value: unknown): Row => typeof value === "object" && value !== null && !Array.isArray(value) ? value as Row : {};

/** ACP select options may contain named groups. Disabled values never become capabilities. */
function values(value: unknown): Row[] {
  if (!Array.isArray(value)) return [];
  return value.flatMap(raw => {
    const item = row(raw);
    if (item.disabled === true) return [];
    if (Array.isArray(item.options)) return values(item.options);
    return typeof item.value === "string" && item.value !== "" ? [item] : [];
  });
}

export function openCodeOption(options: readonly unknown[], kind: "model" | "variant"): Row {
  // OpenCode 1.19.6: thought_level is the effort option's category, never its configId.
  const matches = options.map(row).filter(option => kind === "model"
    ? option.id === "model"
    : option.id === "effort" && option.category === "thought_level");
  const option = matches[0];
  if (matches.length !== 1 || option?.type !== "select" || typeof option.id !== "string") {
    throw new Error(`OpenCode must advertise one ACP ${kind} select option`);
  }
  return option;
}

export function openCodeVariants(options: readonly unknown[]): string[] {
  return [...new Set(values(openCodeOption(options, "variant").options).map(item => item.value as string))];
}

export function parseOpenCodeModels(options: readonly unknown[]): readonly HarnessModelRow[] {
  const option = openCodeOption(options, "model");
  const seen = new Set<string>();
  return values(option.options).flatMap(item => {
    const id = item.value as string;
    if (seen.has(id)) return [];
    seen.add(id);
    return [{ id, name: typeof item.name === "string" ? item.name : id, default: option.currentValue === id }];
  });
}

export async function selectOpenCodeModel(client: AcpClient, model: string): Promise<void> {
  const option = openCodeOption(client.configOptions, "model");
  if (!parseOpenCodeModels(client.configOptions).some(item => item.id === model)) {
    throw new Error(`OpenCode does not advertise model '${model}'`);
  }
  // Always set it: a resumed session's variant choices must be refreshed for this model.
  await client.requireConfigOption(option.id as string, model);
  if (openCodeOption(client.configOptions, "model").currentValue !== model) {
    throw new Error(`OpenCode did not confirm model '${model}'`);
  }
}

/** No effort adaptation: a variant names an exact native option. Omission selects low, the lowest enabled variant. */
export async function selectOpenCodeOptions(client: AcpClient, model: string, variant: string | null): Promise<string> {
  await selectOpenCodeModel(client, model);
  const selected = variant ?? "low";
  const option = openCodeOption(client.configOptions, "variant");
  if (!openCodeVariants(client.configOptions).includes(selected)) {
    throw new Error(`OpenCode model '${model}' does not advertise variant '${selected}'`);
  }
  await client.requireConfigOption(option.id as string, selected);
  if (openCodeOption(client.configOptions, "model").currentValue !== model ||
      openCodeOption(client.configOptions, "variant").currentValue !== selected) {
    throw new Error(`OpenCode did not confirm model '${model}' and variant '${selected}' together`);
  }
  assertOpenCodeOptions(client, model, selected);
  return selected;
}

/** Recheck immediately before every prompt, including a steer after a cancellation. */
export function assertOpenCodeOptions(client: Pick<AcpClient, "configOptions">, model: string, variant: string): void {
  if (openCodeOption(client.configOptions, "model").currentValue !== model ||
      !parseOpenCodeModels(client.configOptions).some(item => item.id === model) ||
      openCodeOption(client.configOptions, "variant").currentValue !== variant ||
      !openCodeVariants(client.configOptions).includes(variant)) {
    throw new Error("OpenCode model or variant changed before dispatch");
  }
}
