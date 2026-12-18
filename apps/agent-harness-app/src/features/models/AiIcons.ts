import manifestJson from "../../assets/ai-icons/manifest.json";

// Which icon shows for a provider, a lab or a model (docs/AI_ICONS.md). Pure: it answers a manifest entry; `AiIcon.tsx` turns the file into a URL.
// A model has no icon of its own: it takes the icon of its maker (lab), and a provider row takes the provider's. The manifest is written by `bun run icons:sync`.

export type AiIconEntry = { readonly file: string; readonly source: string; readonly sourceId: string; readonly monochrome?: boolean; readonly mono?: string };
export type AiIconManifest = { readonly icons: Readonly<Record<string, AiIconEntry>>; readonly aliases: Readonly<Record<string, string>>; readonly missing: readonly string[] };

/** Which side of a model row the icon stands for: the provider that serves it, or the lab that made it (docs/AI_ICONS.md, "Provider or lab"). */
export const AiIconScope = { Provider: "provider", Lab: "lab" } as const;
export type AiIconScope = (typeof AiIconScope)[keyof typeof AiIconScope];

export type AiIconQuery = {
  /** The provider id (`anthropic`, `openrouter`, `bedrock-eu`). */
  readonly provider?: string | null;
  /** The lab: an id, or an OpenRouter lab (`~anthropic`, `x-ai`). */
  readonly lab?: string | null;
  /** An address `<provider>:<model>`, a card id `<lab>/<model>` or a wire id; the model part may name a lab (`anthropic/claude-x`, `eu.anthropic.claude-x`) or only a family (`claude-x`). */
  readonly modelId?: string | null;
  readonly family?: string | null;
  /** `provider`: only the serving provider. `lab`: only the maker (the lab, a lab named in the model id, the family). Unset: the maker first, then the provider. */
  readonly scope?: AiIconScope;
};
export type AiIconRef = { readonly key: string; readonly file: string; readonly monochrome: boolean };

export const AI_ICON_MANIFEST: AiIconManifest = manifestJson as AiIconManifest;

/** The region or scope prefix of a Bedrock inference profile (`eu.anthropic.claude-x`): not a lab. */
const REGION_PREFIXES: ReadonlySet<string> = new Set(["eu", "us", "apac", "au", "jp", "ca", "global", "us-gov"]);

/**
 * Ids this app and its hosts spell differently from the manifest (the manifest keeps the models.dev and OpenRouter ids). One table, first match wins; the target must have an
 * icon, else the id has none. Provider ids: `bedrock-eu`, `bedrock-us`, `bedrock-eu-north` (the host's Bedrock regions), `vertex`, `azure-openai`. Lab ids: the word a wire id carries.
 */
const ID_RULES: ReadonlyArray<readonly [RegExp, string]> = [
  [/^bedrock(-.+)?$/, "amazon-bedrock"],
  [/^(aws|amazon-ai)$/, "amazon"],
  [/^(vertex|vertex-?ai|google-vertex-ai)$/, "google-vertex"],
  [/^(anthropic-vertex|vertex-anthropic)$/, "google-vertex-anthropic"],
  [/^(azure-openai|azure-ai|azure-ai-foundry)$/, "azure"],
  [/^(gemini|google-ai|googleai|google-gemini|google-ai-studio)$/, "google"],
  [/^(moonshot|kimi)$/, "moonshotai"],
  [/^(zhipu|glm)$/, "zai"],
  [/^lm-?studio$/, "lmstudio"],
  [/^(mistral-ai|mistralai)$/, "mistral"],
  [/^(meta-llama|llama)$/, "meta"],
  [/^(openai-compatible|openai-responses)$/, "openai"],
  // the subscription harnesses (docs/HARNESSES.md): a harness shows the icon of its vendor; `antigravity` has an icon of its own (made by hand, docs/AI_ICONS.md)
  [/^claude[_-]?code$/, "anthropic"],
  [/^codex$/, "openai"],
  [/^grok$/, "xai"],
];

/** A model name that names its lab without saying it (`claude-haiku`, `gpt-5`, `llama3`): every rule that matches the name gives a lab, in this order. */
const FAMILY_RULES: ReadonlyArray<readonly [RegExp, string]> = [
  [/(^|[^a-z])(claude|sonnet|haiku|opus)/, "anthropic"],
  [/(^|[^a-z])(gpt|chatgpt|codex|dall-e|whisper)|(^|[^a-z0-9])o[134](-|$)/, "openai"],
  [/(^|[^a-z])(gemini|gemma|palm)/, "google"],
  [/(^|[^a-z])llama/, "meta"],
  [/(^|[^a-z])(mistral|mixtral|codestral|ministral|pixtral|magistral|devstral)/, "mistral"],
  [/(^|[^a-z])(qwen|qwq)/, "qwen"],
  [/(^|[^a-z])deepseek/, "deepseek"],
  [/(^|[^a-z])glm/, "zai"],
  [/(^|[^a-z])(kimi|moonshot)/, "moonshotai"],
  [/(^|[^a-z])grok/, "xai"],
  [/(^|[^a-z])antigravity/, "antigravity"],
  [/(^|[^a-z])(nova|titan)/, "amazon"],
  [/(^|[^a-z])command(-|$)/, "cohere"],
  [/(^|[^a-z])phi-?\d/, "microsoft"],
  [/(^|[^a-z])jamba/, "ai21"],
  [/(^|[^a-z])(minimax|abab)/, "minimax"],
  [/(^|[^a-z])sonar/, "perplexity"],
  [/(^|[^a-z])nemotron/, "nvidia"],
  [/(^|[^a-z])granite/, "ibm-granite"],
  [/(^|[^a-z])ernie/, "baidu"],
  [/(^|[^a-z])hunyuan/, "tencent"],
  [/(^|[^a-z])(doubao|seed-)/, "bytedance"],
  [/(^|[^a-z])mimo/, "xiaomi"],
  [/(^|[^a-z])palmyra/, "writer"],
];

const clean = (id: string | null | undefined): string => (id ?? "").trim().toLowerCase().replace(/^~+/, "");

/** The labs a model id names: the part before a slash, or the dotted segments before the model's own name, without the region prefix. */
export function labsOfModelId(modelPart: string): string[] {
  const id = clean(modelPart);
  const slash = id.indexOf("/");
  if (slash > 0) {
    return [id.slice(0, slash)];
  }
  const segments = id.split(".");
  return segments.slice(0, -1).filter((segment) => segment !== "" && !REGION_PREFIXES.has(segment));
}

/** The labs a model name implies (`claude-haiku-5`: anthropic), by the family table. */
export const familyLabsOf = (name: string): string[] => FAMILY_RULES.filter(([pattern]) => pattern.test(clean(name))).map(([, lab]) => lab);

function entryOf(manifest: AiIconManifest, id: string): AiIconRef | null {
  const wanted = clean(id);
  if (wanted === "") {
    return null;
  }
  const ruled = ID_RULES.find(([pattern]) => pattern.test(wanted))?.[1];
  for (const key of [manifest.aliases[wanted] ?? wanted, ...(ruled === undefined ? [] : [ruled])]) {
    const entry = manifest.icons[key];
    if (entry !== undefined) {
      return { key, file: entry.file, monochrome: entry.monochrome === true };
    }
  }
  return null;
}

/** Splits `<provider>:<model>`. A colon inside a wire id (`meta.llama3-70b-v1:0`) is not a provider separator: a provider id has no dot and no slash. */
function splitAddress(modelId: string): { readonly provider: string; readonly model: string } {
  const colon = modelId.indexOf(":");
  const head = colon > 0 ? modelId.slice(0, colon) : "";
  return head === "" || /[./]/.test(head) ? { provider: "", model: modelId } : { provider: head, model: modelId.slice(colon + 1) };
}

/**
 * The icon for a model, a lab or a provider, or null (the caller draws its own fallback). By `scope`: `provider` the serving provider (`provider`, or the one in the address);
 * `lab` the maker (`lab`, a lab inside the model id, the family); unset, the maker and then the provider. Each id goes through the manifest aliases and `ID_RULES`.
 */
export function aiIconFor(query: AiIconQuery, manifest: AiIconManifest = AI_ICON_MANIFEST): AiIconRef | null {
  const address = splitAddress(query.modelId ?? "");
  const providers = [query.provider, address.provider];
  const labs = [query.lab, ...labsOfModelId(address.model), query.family, ...familyLabsOf(query.family ?? ""), ...familyLabsOf(query.modelId ?? "")];
  const candidates = query.scope === AiIconScope.Provider ? providers : query.scope === AiIconScope.Lab ? labs : [...labs, ...providers];
  for (const candidate of candidates) {
    const found = entryOf(manifest, candidate ?? "");
    if (found !== null) {
      return found;
    }
  }
  return null;
}

/** The query for a picker row: its provider and lab when the row says them, and its address (`provider:model`) in any case. */
export const iconOf = (entry: { readonly providerId?: string; readonly labId?: string; readonly lab?: { readonly id: string } | null } | undefined, address: string): AiIconQuery => ({
  provider: entry?.providerId ?? null,
  lab: entry?.labId ?? entry?.lab?.id ?? null,
  modelId: address,
});
