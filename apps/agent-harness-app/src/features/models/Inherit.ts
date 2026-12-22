import { FieldKind, fieldSpec, formatField, getAt } from "./Fields";
import type { Dict, FieldSpec } from "./Fields";

// A provider model (link) inherits most of what it serves from its model's card and its provider's `model_defaults`, and overrides the rest. The editor shows the
// two side by side: what is inherited (greyed, with the layer it comes from) and the link's own value. The pure part: which value, from where.

/** An overridable field of a link: where the model's card and the provider's defaults hold the same thing (a path, or none when only a link has it). */
export type LinkField = FieldSpec & { readonly card?: readonly string[]; readonly providerDefault: boolean; readonly sourcePath: string };

const sourcePathOf = (path: string): string => {
  if (path.startsWith("overrides.")) return path.slice("overrides.".length);
  switch (path) {
    case "context_length": return "input.max_tokens";
    case "max_completion_tokens": return "output.max_tokens";
    case "supported_parameters": return "input.parameters";
    default: return path;
  }
};

const link = (path: string, label: string, kind: FieldKind, extra: { card?: string; providerDefault?: boolean; help?: string } = {}): LinkField => ({
  ...fieldSpec(path, label, kind, extra.help),
  sourcePath: sourcePathOf(path),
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
  link("overrides.defaults.max_output_tokens", "Default max output (tokens)", FieldKind.Int, { providerDefault: true, help: "Used when a session sets none." }),
  link("overrides.defaults.temperature", "Default randomness (0 to 1)", FieldKind.Fraction, { card: "default_parameters.temperature", providerDefault: true }),
  link("overrides.defaults.top_p", "Default top P (0 to 1)", FieldKind.Fraction, { card: "default_parameters.top_p", providerDefault: true }),
  link("overrides.defaults.reasoning", "Default reasoning", FieldKind.Text, { card: "reasoning.default_effort", providerDefault: true, help: "One of: off, minimal, low, medium, high, xhigh, max." }),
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

/** The layers a value can come from, as the host names them (`inherited`), and how a person reads them. */
export const LAYER_NAME: Readonly<Record<string, string>> = {
  model: "the model",
  provider_default: "the provider's defaults",
  link: "this provider model",
  user: "your changes",
};

export type FieldView = {
  readonly field: LinkField;
  /** What the link itself sets, as the box shows it ("" when it sets nothing). */
  readonly own: string;
  readonly overridden: boolean;
  /** What it inherits when it does not override ("" when nothing gives a value). */
  readonly inherited: string;
  /** The layer the inherited value comes from, as the host said (or worked out here), or null. */
  readonly source: string | null;
};

/** The inherited and the own value of each overridable field of a link. `inherited` is the host's `inherited` map of the link row, kept when it names a layer. */
export function inheritedView(linkFields: Dict | undefined, card: Dict | undefined, provider: Dict | undefined, hostSources?: Dict): FieldView[] {
  return LINK_FIELDS.map((field) => {
    const ownValue = getAt(linkFields, field.path);
    const fromProvider = field.providerDefault ? getAt(provider, ["model_defaults", ...field.path]) : undefined;
    const fromCard = field.card === undefined ? undefined : getAt(card, field.card);
    const [value, layer] = fromProvider !== undefined ? [fromProvider, "provider_default"] : fromCard !== undefined ? [fromCard, "model"] : [undefined, null];
    const said = hostSources?.[field.sourcePath];
    return {
      field,
      own: formatField(field, ownValue),
      overridden: ownValue !== undefined,
      inherited: formatField(field, value),
      // when the link overrides, the host's layer is the link's own; what is inherited is then the one worked out here
      source: ownValue === undefined && typeof said === "string" && value !== undefined ? said : layer,
    };
  });
}
