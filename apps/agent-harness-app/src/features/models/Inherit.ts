import { FieldKind, fieldSpec, formatField, getAt } from "./Fields";
import type { Dict, FieldSpec } from "./Fields";


export type LinkField = FieldSpec & { readonly card?: readonly string[]; readonly providerDefault: boolean };

const link = (path: string, label: string, kind: FieldKind, extra: { card?: string; providerDefault?: boolean; help?: string } = {}): LinkField => ({
  ...fieldSpec(path, label, kind, extra.help),
  ...(extra.card === undefined ? {} : { card: extra.card.split(".") }),
  providerDefault: extra.providerDefault ?? false,
});

export const LINK_FIELDS: readonly LinkField[] = [
  link("context_length", "Window (tokens)", FieldKind.Int, { card: "context_length", providerDefault: true }),
  link("max_completion_tokens", "Max output (tokens)", FieldKind.Int, { card: "top_provider.max_completion_tokens", providerDefault: true }),
  link("max_prompt_tokens", "Max prompt (tokens)", FieldKind.Int),
  link("supported_parameters", "Parameters", FieldKind.List, { card: "supported_parameters", providerDefault: true, help: "Separated by commas." }),
  link("overrides.input.modalities", "Input modalities (narrowing)", FieldKind.Names, { card: "architecture.input_modalities", providerDefault: true, help: "Only names the model already accepts: a link can narrow, not widen." }),
  link("overrides.input.reasoning.supported_efforts", "Reasoning efforts", FieldKind.List, { card: "reasoning.supported_efforts", providerDefault: true, help: "Separated by commas." }),
  link("pricing.prompt", "Input price (USD per million tokens)", FieldKind.Price, { card: "pricing.prompt" }),
  link("pricing.completion", "Output price (USD per million tokens)", FieldKind.Price, { card: "pricing.completion" }),
  link("pricing.input_cache_read", "Cache read price (USD per million tokens)", FieldKind.Price, { card: "pricing.input_cache_read" }),
  link("pricing.input_cache_write", "Cache write price (USD per million tokens)", FieldKind.Price, { card: "pricing.input_cache_write" }),
  link("discount", "Discount (0 to 1)", FieldKind.Fraction),
  link("overrides.input.cache_points", "Cache points", FieldKind.Bool, { card: "extensions.caching.cache_points", providerDefault: true }),
  link("overrides.input.cache_min_tokens", "Cache minimum (tokens)", FieldKind.Int, { card: "extensions.caching.cache_min_tokens", providerDefault: true }),
  link("overrides.input.cache_points_max", "Cache points at most", FieldKind.Int, { card: "extensions.caching.cache_points_max", providerDefault: true }),
  link("overrides.input.cache_ttl_1h", "Cache one hour", FieldKind.Bool, { card: "extensions.caching.cache_ttl_1h", providerDefault: true }),
];

export const LAYER_NAME: Readonly<Record<string, string>> = {
  model: "the model",
  provider_default: "the provider's defaults",
  link: "this provider model",
  user: "your changes",
};

export type FieldView = {
  readonly field: LinkField;
  readonly own: string;
  readonly overridden: boolean;
  readonly inherited: string;
  readonly source: string | null;
};

export function inheritedView(linkFields: Dict | undefined, card: Dict | undefined, provider: Dict | undefined, hostSources?: Dict): FieldView[] {
  return LINK_FIELDS.map((field) => {
    const ownValue = getAt(linkFields, field.path);
    const fromProvider = field.providerDefault ? getAt(provider, ["model_defaults", ...field.path]) : undefined;
    const fromCard = field.card === undefined ? undefined : getAt(card, field.card);
    const [value, layer] = fromProvider !== undefined ? [fromProvider, "provider_default"] : fromCard !== undefined ? [fromCard, "model"] : [undefined, null];
    const said = hostSources?.[field.id];
    return {
      field,
      own: formatField(field, ownValue),
      overridden: ownValue !== undefined,
      inherited: formatField(field, value),
      source: ownValue === undefined && typeof said === "string" && value !== undefined ? said : layer,
    };
  });
}
