import type { CatalogueRow, ModelCatalogue } from "./Catalogue";
import { fieldsOf, modelOfLink, providerOfLink } from "./Catalogue";
import { getAt } from "./Fields";
import type { Dict } from "./Fields";

export type ModelLimits = {
  readonly contextTokens?: number | null;
  readonly maxPromptTokens?: number | null;
  readonly maxOutputTokens?: number | null;
  readonly outputModalities?: readonly string[];
  readonly sources?: Readonly<Partial<Record<"contextTokens" | "maxPromptTokens" | "maxOutputTokens", string>>>;
  readonly refreshSummary?: string;
  readonly metadataEvidence?: string;
};

/** Advertised evidence is separate from the configured effective limits. */
export type MetadataRefreshLike = {
  readonly phase: string;
  readonly nextAttemptAt: number;
  readonly data: readonly {
    readonly modelId: string;
    readonly limits: Readonly<Record<string, { readonly value: number; readonly source: {
      readonly url: string; readonly field: string; readonly modelId: string; readonly retrievedAt: string; readonly scope: string;
    } } | undefined>>;
  }[];
};

export function metadataRefreshView(metadata?: MetadataRefreshLike): Pick<ModelLimits, "refreshSummary" | "metadataEvidence"> {
  if (metadata === undefined) return {};
  const cached = metadata.data.some(row => Object.values(row.limits).some(Boolean));
  const stale = metadata.nextAttemptAt > 0 && metadata.nextAttemptAt <= Date.now();
  return {
    refreshSummary: `Metadata ${metadata.phase}${cached && (stale || metadata.phase === "failed" || metadata.phase === "cancelled") ? " (cached)" : ""}`,
    metadataEvidence: metadata.data.flatMap(row => Object.entries(row.limits).flatMap(([key, limit]) => limit === undefined ? [] :
      [`Advertised ${key}: ${limit.value}; ${limit.source.url}; ${limit.source.field}; model ${limit.source.modelId}; ${limit.source.scope}; retrieved ${limit.source.retrievedAt}`])).join("\n") || "No verified provider metadata. Effective values may come from configuration.",
  };
}

export type HarnessLimitMetadata = {
  readonly contextTokens?: SourcedLimit;
  readonly maxPromptTokens?: SourcedLimit;
  readonly maxOutputTokens?: SourcedLimit;
};

type SourcedLimit = {
  readonly value: number;
  readonly source: {
    readonly kind: string;
    readonly field: string;
    readonly modelId: string;
    readonly retrievedAt: string;
    readonly scope: string;
    readonly harnessVersion?: string;
  };
};

export const TokenLimitKind = { Known: "known", Unknown: "unknown", NotApplicable: "not_applicable" } as const;
export type TokenLimitView = {
  readonly label: string;
  readonly shortLabel: string;
  readonly explanation: string;
  readonly kind: (typeof TokenLimitKind)[keyof typeof TokenLimitKind];
  readonly text: string;
  readonly source?: string;
};

/** Metadata is descriptive: invalid limits stay unknown, and quantities never supply one another. */
export const tokenCount = (value: unknown): number | undefined => typeof value === "number" && Number.isSafeInteger(value) && value > 0 ? value : undefined;

const QUANTITIES = [
  ["contextTokens", "Context", "Context", "Total tokens shared by the input and the generated reply."],
  ["maxPromptTokens", "Max prompt", "Prompt", "Maximum input tokens, including instructions, history, tools and the current request."],
  ["maxOutputTokens", "Max output", "Output", "Maximum tokens the model can generate in one reply."],
] as const;

export function tokenLimitViews(limits: ModelLimits = {}): TokenLimitView[] {
  return QUANTITIES.map(([key, label, shortLabel, explanation]) => {
    const value = tokenCount(limits[key]);
    const notApplicable = key === "maxOutputTokens" && value === undefined && limits.outputModalities !== undefined && limits.outputModalities.length > 0 && !limits.outputModalities.includes("text");
    return {
      label, shortLabel, explanation,
      kind: value !== undefined ? TokenLimitKind.Known : notApplicable ? TokenLimitKind.NotApplicable : TokenLimitKind.Unknown,
      text: value !== undefined ? value.toLocaleString("en-US") : notApplicable ? "N/A" : "Unknown",
      source: limits.sources?.[key],
    };
  });
}

/** Exact installed model metadata only; aliases get no numbers from their names. */
export function harnessLimits(modelId: string, metadata?: HarnessLimitMetadata): ModelLimits {
  const values: Partial<Record<(typeof QUANTITIES)[number][0], number>> = {};
  const sources: Partial<Record<(typeof QUANTITIES)[number][0], string>> = {};
  for (const [key] of QUANTITIES) {
    const limit = metadata?.[key];
    if (limit === undefined || tokenCount(limit.value) === undefined || limit.source.modelId !== modelId) continue;
    values[key] = limit.value;
    const source = limit.source;
    sources[key] = `${source.kind}: ${source.field}; model ${source.modelId}; ${source.scope}; retrieved ${source.retrievedAt}${source.harnessVersion === undefined ? "" : `; harness ${source.harnessVersion}`}`;
  }
  return { ...values, sources };
}

const outputNames = (value: unknown): string[] | undefined => Array.isArray(value)
  ? value.map((one) => typeof one === "string" ? one : typeof one === "object" && one !== null ? String((one as Dict)["type"] ?? "") : "").filter(Boolean)
  : undefined;

/** The same field precedence as catalogue resolution: card, provider defaults, offering. No prompt ceiling is inferred. */
export function catalogueLimits(catalogue: ModelCatalogue, row: CatalogueRow): ModelLimits {
  const card = row.kind === "link" ? modelOfLink(catalogue, row) : row;
  const provider = row.kind === "link" ? catalogue.providers.find((one) => one.id === providerOfLink(row.id)) : undefined;
  const layers = [
    { fields: fieldsOf(card), label: `Model card ${card?.id ?? ""}` },
    { fields: getAt(fieldsOf(provider), ["model_defaults"]) as Dict | undefined, label: `Provider defaults ${provider?.id ?? ""}` },
    ...(row.kind === "link" ? [{ fields: fieldsOf(row), label: `Provider model ${row.id}` }] : []),
  ];
  const values: Record<string, unknown> = {};
  const sources: Partial<Record<(typeof QUANTITIES)[number][0], string>> = {};
  for (const { fields, label } of layers) {
    for (const [key, paths] of [
      ["contextTokens", ["context_length", "overrides.input.max_tokens"]],
      ["maxPromptTokens", ["max_prompt_tokens"]],
      ["maxOutputTokens", ["top_provider.max_completion_tokens", "max_completion_tokens", "overrides.output.max_tokens"]],
    ] as const) {
      for (const path of paths) {
        const value = getAt(fields, path.split("."));
        if (value !== undefined) {
          values[key] = tokenCount(value);
          sources[key] = `${label}: ${path}`;
        }
      }
    }
    for (const path of ["architecture.output_modalities", "overrides.output.modalities"]) {
      const names = outputNames(getAt(fields, path.split(".")));
      if (names !== undefined) values["outputModalities"] = names;
    }
  }
  return { ...values, sources } as ModelLimits;
}

export function offeringLimits(capabilities: Readonly<Record<string, unknown>>, maxPromptTokens?: number | null, sources?: Readonly<Record<string, string>>): ModelLimits {
  const input = (capabilities["input"] ?? {}) as Readonly<Record<string, unknown>>;
  const output = (capabilities["output"] ?? {}) as Readonly<Record<string, unknown>>;
  return {
    contextTokens: tokenCount(input["maxTokens"]),
    maxPromptTokens: tokenCount(maxPromptTokens),
    maxOutputTokens: tokenCount(output["maxTokens"]),
    outputModalities: outputNames(output["modalities"]),
    sources: {
      contextTokens: sources?.["input.max_tokens"],
      maxPromptTokens: sources?.["max_prompt_tokens"],
      maxOutputTokens: sources?.["output.max_tokens"],
    },
  };
}
