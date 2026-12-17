import manifestJson from "../../assets/ai-icons/manifest.json";

// Which icon shows for a provider, a lab or a model (docs/AI_ICONS.md). Pure: it answers a manifest entry; `AiIcon.tsx` turns the file into a URL.
// A model has no icon of its own: it takes the icon of its provider, else of its lab. The manifest is written by `bun run icons:sync`.

export type AiIconEntry = { readonly file: string; readonly source: string; readonly sourceId: string; readonly monochrome?: boolean; readonly mono?: string };
export type AiIconManifest = { readonly icons: Readonly<Record<string, AiIconEntry>>; readonly aliases: Readonly<Record<string, string>>; readonly missing: readonly string[] };
export type AiIconQuery = {
  /** The provider id (`anthropic`, `openrouter`, `bedrock-eu`). */
  readonly provider?: string | null;
  /** The lab: an id, or an OpenRouter lab (`~anthropic`, `x-ai`). */
  readonly lab?: string | null;
  /** An address `<provider>:<model>`; the model part may name a lab (`anthropic/claude-x`, `eu.anthropic.claude-x`). */
  readonly modelId?: string | null;
  readonly family?: string | null;
};
export type AiIconRef = { readonly key: string; readonly file: string; readonly monochrome: boolean };

export const AI_ICON_MANIFEST: AiIconManifest = manifestJson as AiIconManifest;

/** The region or scope prefix of a Bedrock inference profile (`eu.anthropic.claude-x`): not a lab. */
const REGION_PREFIXES: ReadonlySet<string> = new Set(["eu", "us", "apac", "au", "jp", "ca", "global", "us-gov"]);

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

function entryOf(manifest: AiIconManifest, id: string): AiIconRef | null {
  const wanted = clean(id);
  if (wanted === "") {
    return null;
  }
  const key = manifest.aliases[wanted] ?? wanted;
  const entry = manifest.icons[key];
  return entry === undefined ? null : { key, file: entry.file, monochrome: entry.monochrome === true };
}

/** The icon for a model or maker, or null (the caller draws its own fallback). The first of: the provider, the lab, the provider of the model id, a lab named inside the model id, the family. */
export function aiIconFor(query: AiIconQuery, manifest: AiIconManifest = AI_ICON_MANIFEST): AiIconRef | null {
  const modelId = query.modelId ?? "";
  const colon = modelId.indexOf(":");
  const idProvider = colon > 0 ? modelId.slice(0, colon) : "";
  const modelPart = colon > 0 ? modelId.slice(colon + 1) : modelId;
  const candidates = [query.provider, query.lab, idProvider, ...labsOfModelId(modelPart), query.family];
  for (const candidate of candidates) {
    const found = entryOf(manifest, candidate ?? "");
    if (found !== null) {
      return found;
    }
  }
  return null;
}

/** The query for a picker row: its provider and lab when the row says them, and its address (`provider:model`) in any case. */
export const iconOf = (entry: { readonly providerId?: string; readonly labId?: string } | undefined, address: string): AiIconQuery => ({
  provider: entry?.providerId ?? null,
  lab: entry?.labId ?? null,
  modelId: address,
});
