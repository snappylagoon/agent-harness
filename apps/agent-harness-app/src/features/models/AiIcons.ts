import manifestJson from "../../assets/ai-icons/manifest.json";


export type AiIconEntry = { readonly file: string; readonly source: string; readonly sourceId: string; readonly monochrome?: boolean; readonly mono?: string };
export type AiIconManifest = { readonly icons: Readonly<Record<string, AiIconEntry>>; readonly aliases: Readonly<Record<string, string>>; readonly missing: readonly string[] };

export const AiIconScope = { Provider: "provider", Lab: "lab" } as const;
export type AiIconScope = (typeof AiIconScope)[keyof typeof AiIconScope];

export type AiIconQuery = {
  readonly provider?: string | null;
  readonly lab?: string | null;
  readonly modelId?: string | null;
  readonly family?: string | null;
  readonly scope?: AiIconScope;
};
export type AiIconRef = { readonly key: string; readonly file: string; readonly monochrome: boolean };

export const AI_ICON_MANIFEST: AiIconManifest = manifestJson as AiIconManifest;

const REGION_PREFIXES: ReadonlySet<string> = new Set(["eu", "us", "apac", "au", "jp", "ca", "global", "us-gov"]);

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
  [/^claude[_-]?code$/, "anthropic"],
  [/^codex$/, "openai"],
  [/^grok$/, "xai"],
];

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

export function labsOfModelId(modelPart: string): string[] {
  const id = clean(modelPart);
  const slash = id.indexOf("/");
  if (slash > 0) {
    return [id.slice(0, slash)];
  }
  const segments = id.split(".");
  return segments.slice(0, -1).filter((segment) => segment !== "" && !REGION_PREFIXES.has(segment));
}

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

function splitAddress(modelId: string): { readonly provider: string; readonly model: string } {
  const colon = modelId.indexOf(":");
  const head = colon > 0 ? modelId.slice(0, colon) : "";
  return head === "" || /[./]/.test(head) ? { provider: "", model: modelId } : { provider: head, model: modelId.slice(colon + 1) };
}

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

/** The display name is the family: a gateway lists models under opaque ids (`claude-custom-0043`) and names them ("Gemini 4 Carbon"), so the name says whose model it is and the id does not. */
export const iconOf = (entry: { readonly providerId?: string; readonly labId?: string; readonly lab?: { readonly id: string } | null; readonly name?: string | null } | undefined, address: string): AiIconQuery => ({
  provider: entry?.providerId ?? null,
  lab: entry?.labId ?? entry?.lab?.id ?? null,
  family: entry?.name ?? null,
  modelId: address,
});
