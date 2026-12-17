// The logic of `bun run icons:sync` with no network and no disk: it works on what a `Get` returns, so a test feeds it fixtures (docs/AI_ICONS.md).
import { createHash } from "node:crypto";

export const MAX_SVG_BYTES = 64 * 1024;

export const IconSource = { ModelsDev: "models.dev", OpenRouter: "openrouter" } as const;
export type IconSource = (typeof IconSource)[keyof typeof IconSource];

export type IconEntry = { file: string; source: IconSource; sourceId: string; monochrome?: true; mono?: string };
export type IconManifest = { icons: Record<string, IconEntry>; aliases: Record<string, string>; missing: string[] };

/** What a request answered: null for a network failure that survived the retries. */
export type Reply = { status: number; type: string; bytes: Uint8Array } | null;
export type Get = (url: string) => Promise<Reply>;

export const MODELS_DEV_API = "https://models.dev/api.json";
export const MODELS_DEV_LOGO = (id: string) => `https://models.dev/logos/${id}.svg`;
export const OPENROUTER_MODELS = "https://openrouter.ai/api/v1/models";
export const OPENROUTER_PROVIDERS = "https://openrouter.ai/api/v1/providers";
export const OPENROUTER_BRAND = (slug: string) => `https://openrouter.ai/images/icons/brands/${slug}.svg`;
/** models.dev answers an unknown id with HTTP 200 and its default icon, so the answer for this id is the default. */
export const UNKNOWN_ID = "nonexistent-xyz";

export const sha1 = (bytes: Uint8Array): string => createHash("sha1").update(bytes).digest("hex");

// ---- SVG validation --------------------------------------------------------------------------------------------------------------------------------

const PROLOG = /^\uFEFF?\s*(?:<\?xml[^>]*\?>\s*)?(?:<!--[\s\S]*?-->\s*)*(?:<!DOCTYPE[^>[]*>\s*)?<svg[\s>]/i;
const BAD: readonly [RegExp, string][] = [
  [/<script/i, "script element"],
  [/<foreignObject/i, "foreignObject element"],
  [/<iframe|<embed|<object/i, "embedded content"],
  [/<!ENTITY/i, "entity declaration"],
  [/\son[a-z]+\s*=/i, "event attribute"],
  [/href\s*=\s*["']?\s*(?:https?:)?\/\//i, "external href"],
  [/href\s*=\s*["']?\s*javascript:/i, "javascript href"],
  [/url\(\s*["']?\s*(?:https?:)?\/\//i, "external url()"],
  [/@import/i, "css import"],
];

export type SvgCheck = { ok: true; svg: string } | { ok: false; why: string };

/** Accept an SVG as it is, or reject it with the reason (never edits it: a file that needs sanitising is a file we do not ship). */
export function checkSvg(bytes: Uint8Array): SvgCheck {
  if (bytes.byteLength === 0) {
    return { ok: false, why: "empty" };
  }
  if (bytes.byteLength >= MAX_SVG_BYTES) {
    return { ok: false, why: "too large" };
  }
  const svg = new TextDecoder().decode(bytes);
  if (!PROLOG.test(svg)) {
    return { ok: false, why: "not an svg" };
  }
  for (const [pattern, why] of BAD) {
    if (pattern.test(svg)) {
      return { ok: false, why };
    }
  }
  return { ok: true, svg };
}

// ---- monochrome ------------------------------------------------------------------------------------------------------------------------------------

const DARK = new Set(["none", "currentcolor", "black", "#000", "#000000", "rgb(0,0,0)", "rgb(0%,0%,0%)", "transparent", "inherit"]);
const COLOR_ATTR = /\b(?:fill|stroke|stop-color|flood-color|color)\s*=\s*(?:"([^"]*)"|'([^']*)')/gi;
const COLOR_CSS = /(?:^|[;{\s"'])(?:fill|stroke|stop-color|flood-color|color)\s*:\s*([^;}"']+)/gi;

/** Black, or so dark that it vanishes on a dark page: every channel of a hex or rgb() colour is at most 0x40. */
function isDark(value: string): boolean {
  if (DARK.has(value)) {
    return true;
  }
  const hex = /^#([0-9a-f]{3}|[0-9a-f]{6})$/.exec(value)?.[1];
  if (hex !== undefined) {
    const full = hex.length === 3 ? [...hex].map((c) => c + c).join("") : hex;
    return [0, 2, 4].every((at) => parseInt(full.slice(at, at + 2), 16) <= 0x40);
  }
  const rgb = /^rgba?\((\d+),(\d+),(\d+)/.exec(value);
  return rgb !== null && [rgb[1], rgb[2], rgb[3]].every((channel) => Number(channel) <= 0x40);
}

/** True when every colour the file names is black or near black (or currentColor, which an `<img>` draws black), so inverting it in a dark theme is safe. */
export function isMonochrome(svg: string): boolean {
  if (/<image[\s>]|<linearGradient|<radialGradient|<pattern/i.test(svg)) {
    return false;
  }
  const values: string[] = [];
  for (const match of svg.matchAll(COLOR_ATTR)) {
    values.push(match[1] ?? match[2] ?? "");
  }
  for (const match of svg.matchAll(COLOR_CSS)) {
    values.push(match[1] ?? "");
  }
  return values.every((value) => isDark(value.trim().toLowerCase().replace(/\s+/g, "")));
}

// ---- keys ------------------------------------------------------------------------------------------------------------------------------------------

/** `~openai` is OpenRouter's alias lab of `openai`; a key is lower case and safe as a file name. */
export const slugKey = (slug: string): string => slug.trim().toLowerCase().replace(/^~+/, "");
export const safeKey = (key: string): boolean => /^[a-z0-9][a-z0-9._-]*$/.test(key) && !key.includes("..");

// ---- the sync --------------------------------------------------------------------------------------------------------------------------------------

export type SyncInput = {
  get: Get;
  aliases: Readonly<Record<string, string>>;
  log: (line: string) => void;
  concurrency?: number;
  /** The progress line every N items. */
  every?: number;
};
export type SyncResult = { manifest: IconManifest; files: Map<string, string>; rejected: { id: string; source: IconSource; why: string }[] };

/** Run `work` over `items`, `limit` at a time, printing `label n/total` every `every` items. */
export async function pool<T, R>(label: string, items: readonly T[], limit: number, every: number, log: (line: string) => void, work: (item: T) => Promise<R>): Promise<R[]> {
  const out = new Array<R>(items.length);
  let next = 0;
  let done = 0;
  const started = Date.now();
  const worker = async () => {
    for (;;) {
      const at = next++;
      if (at >= items.length) {
        return;
      }
      out[at] = await work(items[at] as T);
      done++;
      if (done % every === 0 || done === items.length) {
        log(`${label} ${done}/${items.length} (${Math.round((Date.now() - started) / 1000)}s)`);
      }
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
  return out;
}

const jsonOf = (reply: Reply, step: string): unknown => {
  if (reply === null || reply.status !== 200) {
    throw new Error(`${step}: HTTP ${reply?.status ?? "failure"}`);
  }
  return JSON.parse(new TextDecoder().decode(reply.bytes));
};

/** The OpenRouter labs (the part of a model id before the slash) and provider slugs, `~` stripped. */
export function openRouterSlugs(models: unknown, providers: unknown): string[] {
  const out = new Set<string>();
  for (const row of (models as { data?: { id?: string }[] }).data ?? []) {
    const lab = row.id?.split("/")[0];
    if (lab !== undefined && lab !== "") {
      out.add(slugKey(lab));
    }
  }
  for (const row of (providers as { data?: { slug?: string }[] }).data ?? []) {
    if (row.slug !== undefined && row.slug !== "") {
      out.add(slugKey(row.slug));
    }
  }
  return [...out].sort();
}

const sortedRecord = <T>(record: Record<string, T>): Record<string, T> => Object.fromEntries(Object.entries(record).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)));

export async function syncIcons({ get, aliases, log, concurrency = 8, every = 25 }: SyncInput): Promise<SyncResult> {
  const files = new Map<string, string>();
  const icons: Record<string, IconEntry> = {};
  const rejected: SyncResult["rejected"] = [];

  log("step models.dev: api.json");
  const api = jsonOf(await get(MODELS_DEV_API), "models.dev api.json") as Record<string, unknown>;
  const providerIds = Object.keys(api).filter(safeKey).sort();
  const unknown = await get(MODELS_DEV_LOGO(UNKNOWN_ID));
  if (unknown === null || unknown.status !== 200) {
    throw new Error("models.dev: the default icon could not be read, so a default cannot be told from an icon");
  }
  const defaultHash = sha1(unknown.bytes);

  log(`step models.dev: ${providerIds.length} logos`);
  const logos = await pool("models.dev logos", providerIds, concurrency, every, log, async (id) => {
    const reply = await get(MODELS_DEV_LOGO(id));
    if (reply === null || reply.status !== 200) {
      return { id, why: `HTTP ${reply?.status ?? "failure"}` } as const;
    }
    if (sha1(reply.bytes) === defaultHash) {
      return { id, why: "default icon" } as const;
    }
    const checked = checkSvg(reply.bytes);
    return checked.ok ? ({ id, svg: checked.svg } as const) : ({ id, why: checked.why } as const);
  });
  for (const logo of logos) {
    if ("svg" in logo && logo.svg !== undefined) {
      const file = `${logo.id}.svg`;
      files.set(file, logo.svg);
      icons[logo.id] = { file, source: IconSource.ModelsDev, sourceId: logo.id, ...(isMonochrome(logo.svg) ? { monochrome: true as const } : {}) };
    } else if ("why" in logo && logo.why !== "default icon") {
      rejected.push({ id: logo.id, source: IconSource.ModelsDev, why: logo.why });
    }
  }

  log("step openrouter: model and provider lists");
  const slugs = openRouterSlugs(jsonOf(await get(OPENROUTER_MODELS), "openrouter models"), jsonOf(await get(OPENROUTER_PROVIDERS), "openrouter providers"));

  // every id worth a look: OpenRouter's, an alias's, and the models.dev ids that had no icon
  const wanted = new Set<string>([...slugs, ...Object.keys(aliases), ...providerIds.filter((id) => icons[id] === undefined)]);
  const brandOf = async (slug: string) => {
    const reply = await get(OPENROUTER_BRAND(slug));
    if (reply === null || reply.status !== 200 || !reply.type.toLowerCase().includes("image/svg+xml")) {
      return null;
    }
    const checked = checkSvg(reply.bytes);
    if (!checked.ok) {
      rejected.push({ id: slug, source: IconSource.OpenRouter, why: checked.why });
      return null;
    }
    return checked.svg;
  };

  // an alias target that has no models.dev icon is looked up on OpenRouter too
  const targets = new Set(Object.values(aliases));
  const toTry = [...new Set([...wanted, ...targets])].filter((id) => safeKey(id) && icons[id] === undefined && !(id in aliases)).sort();
  log(`step openrouter: ${toTry.length} brand icons`);
  const brands = await pool("openrouter brands", toTry, concurrency, every, log, async (id) => ({ id, svg: await brandOf(id) }));
  for (const brand of brands) {
    if (brand.svg !== null) {
      const file = `${brand.id}.svg`;
      files.set(file, brand.svg);
      icons[brand.id] = { file, source: IconSource.OpenRouter, sourceId: brand.id, ...(isMonochrome(brand.svg) ? { monochrome: true as const } : {}) };
    }
  }

  const resolvedAliases: Record<string, string> = {};
  for (const [slug, target] of Object.entries(aliases)) {
    if (icons[target] !== undefined) {
      resolvedAliases[slug] = target;
    }
  }

  // the optional mono variant of OpenRouter: `brands/<slug>-mono.svg`, kept next to the icon of the key the slug resolves to
  const monoFor = new Map<string, string>();
  for (const slug of [...wanted].sort()) {
    const key = resolvedAliases[slug] ?? slug;
    if (icons[key] !== undefined && !monoFor.has(key)) {
      monoFor.set(key, slug);
    }
  }
  log(`step openrouter: ${monoFor.size} mono variants`);
  const monos = await pool("openrouter mono", [...monoFor], concurrency, every, log, async ([key, slug]) => {
    const found = (await brandOf(`${slug}-mono`)) ?? (slug === key ? null : await brandOf(`${key}-mono`));
    return { key, svg: found };
  });
  for (const mono of monos) {
    if (mono.svg !== null) {
      const file = `${mono.key}.mono.svg`;
      files.set(file, mono.svg);
      (icons[mono.key] as IconEntry).mono = file;
    }
  }

  const missing = [...new Set([...providerIds, ...slugs, ...Object.keys(aliases)].filter((id) => icons[id] === undefined && resolvedAliases[id] === undefined))].sort();
  // an alias that has a key of its own is redundant
  for (const slug of Object.keys(resolvedAliases)) {
    if (icons[slug] !== undefined) {
      delete resolvedAliases[slug];
    }
  }
  return { manifest: { icons: sortedRecord(icons), aliases: sortedRecord(resolvedAliases), missing }, files, rejected };
}

// ---- --check ---------------------------------------------------------------------------------------------------------------------------------------

/** The drift between a manifest and the files of the folder (name -> bytes); empty when they agree. No network. */
export function verifyManifest(manifest: IconManifest, files: ReadonlyMap<string, Uint8Array>): string[] {
  const problems: string[] = [];
  const listed = new Set<string>();
  for (const [key, entry] of Object.entries(manifest.icons)) {
    for (const file of [entry.file, ...(entry.mono === undefined ? [] : [entry.mono])]) {
      listed.add(file);
      const bytes = files.get(file);
      if (bytes === undefined) {
        problems.push(`${key}: file ${file} is missing`);
        continue;
      }
      const checked = checkSvg(bytes);
      if (!checked.ok) {
        problems.push(`${key}: ${file} is not a safe svg (${checked.why})`);
      } else if (file === entry.file && isMonochrome(checked.svg) !== (entry.monochrome === true)) {
        problems.push(`${key}: monochrome flag does not match ${file}`);
      }
    }
  }
  for (const file of [...files.keys()].sort()) {
    if (!listed.has(file)) {
      problems.push(`${file}: file is not in the manifest`);
    }
  }
  for (const [slug, key] of Object.entries(manifest.aliases)) {
    if (manifest.icons[key] === undefined) {
      problems.push(`alias ${slug}: target ${key} has no icon`);
    }
  }
  for (const id of manifest.missing) {
    if (manifest.icons[id] !== undefined || manifest.aliases[id] !== undefined) {
      problems.push(`missing ${id}: it has an icon`);
    }
  }
  return problems;
}
