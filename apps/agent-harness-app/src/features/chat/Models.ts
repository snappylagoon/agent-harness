// The logic under the model selector, free of React: the offerings of `models.list` as entries (name, maker, supported reasoning
// efforts), grouped by serving provider, filtered, with favourites, Ctrl+n shortcuts and reasoning carry-over.
import { AI_REASONING_EFFORTS, LOCAL_REASONING_CHOICES, ReasoningChoiceKind as ReasoningKindValue, localReasoningChoice, providerDisplayName, reasoningChoices } from "@agent-harness/core/ModelSelection";
import { AiFileMedium } from "@agent-harness/core/BrowserInput";
import type { ReasoningChoiceKind, ReasoningChoiceState } from "@agent-harness/core/ModelSelection";
export { ReasoningChoiceKind } from "@agent-harness/core/ModelSelection";
import { harnessLimits, offeringLimits, metadataRefreshView } from "../models/Limits";
import type { HarnessLimitMetadata, ModelLimits, MetadataRefreshLike } from "../models/Limits";

/** Local composer choices in scale order; the engine retains its wider compatible vocabulary. */
export const EFFORT_SCALE = LOCAL_REASONING_CHOICES;
export type Effort = (typeof EFFORT_SCALE)[number];

const EFFORT_LABEL: Readonly<Record<Effort, string>> = { off: "Off", low: "Low", medium: "Medium", high: "High", xhigh: "xHigh" };

const isEffort = (value: unknown): value is Effort => EFFORT_SCALE.some((effort) => effort === value);

/** The words of a reasoning level; a level this app does not know is shown as it is. */
export const effortLabel = (effort: string, native = false): string => {
  if (native && !isEffort(effort)) return effort.charAt(0).toUpperCase() + effort.slice(1);
  const local = localReasoningChoice(effort);
  return isEffort(local) ? EFFORT_LABEL[local] : effort;
};

/** How many rows show before "Show more", and how many get a Ctrl+n shortcut. */
export const SHORTCUT_COUNT = 4;

/** The part of an offering the selector reads (what `models.list` answers). */
export type OfferingLike = {
  readonly address: string;
  readonly name: string | null;
  readonly providerId: string;
  readonly lab?: { readonly id: string; readonly name: string } | null;
  readonly capabilities: Readonly<Record<string, unknown>>;
  readonly maxPromptTokens?: number | null;
  readonly sources?: Readonly<Record<string, string>>;
  readonly metadataRefresh?: MetadataRefreshLike;
};

export type ModelEntry = {
  readonly address: string;
  readonly name: string;
  /** The tab it is listed under: the provider that serves it, independently of its creator. */
  readonly groupId: string;
  readonly groupName: string;
  /** The ids the icon of the model is found by (`aiIconFor`); unset when the row does not say. */
  readonly providerId?: string;
  readonly labId?: string;
  readonly creatorName?: string;
  readonly limits?: ModelLimits;
  /** The efforts it honours, in scale order; empty unless `reasoning` is "levels". */
  readonly efforts: readonly string[];
  readonly defaultEffort: string | null;
  /** What the data says: "levels" it lists efforts, "none" it says the model does not reason, "unknown" it says nothing usable (never read as "none"). */
  readonly reasoning: ReasoningKind;
};

export type ReasoningKind = ReasoningChoiceKind;

const asRecord = (value: unknown): Record<string, unknown> => (typeof value === "object" && value !== null ? (value as Record<string, unknown>) : {});

/**
 * The reasoning of an offering: `capabilities.input.reasoning.supportedEfforts` (an array on the wire) and its default. An empty array says the
 * model does not reason; anything that is not a list of known efforts (a missing field, `{}` from an engine that did not encode sets) says nothing.
 */
export function reasoningOf(capabilities: Readonly<Record<string, unknown>>): ReasoningChoiceState {
  return reasoningChoices(asRecord(asRecord(capabilities["input"])["reasoning"]));
}

export function isNonChatOffering({ capabilities }: Pick<OfferingLike, "capabilities">): boolean {
  const hasNoText = (values: unknown): boolean => {
    if (values instanceof Set) return values.size > 0 && !values.has(AiFileMedium.Text);
    return Array.isArray(values) && values.length > 0 && !values.includes(AiFileMedium.Text);
  };
  return hasNoText(asRecord(capabilities.input).modalities) || hasNoText(asRecord(capabilities.output).modalities);
}

export function entryOf(offering: OfferingLike): ModelEntry {
  const { efforts, defaultEffort, kind } = reasoningOf(offering.capabilities);
  const lab = offering.lab ?? null;
  return {
    address: offering.address,
    name: offering.name ?? offering.address,
    groupId: `provider:${offering.providerId}`,
    groupName: providerDisplayName(offering.providerId),
    providerId: offering.providerId,
    ...(lab === null ? {} : { labId: lab.id }),
    ...(lab === null ? {} : { creatorName: lab.name }),
    efforts,
    defaultEffort,
    reasoning: kind,
    limits: { ...offeringLimits(offering.capabilities, offering.maxPromptTokens, offering.sources), ...metadataRefreshView(offering.metadataRefresh) },
  };
}

/** One row of `harnesses.models` as the selector reads it. */
export type HarnessModelsRow = {
  readonly harnessId: string;
  readonly name: string;
  readonly models: readonly { readonly id: string; readonly name: string; readonly isDefault: boolean; readonly limits?: HarnessLimitMetadata; readonly reasoning?: { readonly supportedEfforts: readonly string[]; readonly defaultEffort?: string } }[];
};

/**
 * The models of harnesses as entries: ONE group `harness:<id>` per harness, named after it (no gateway provider groups). The address is the id the CLI takes (the value of the
 * `model` label). Advertised reasoning uses the shared capability adapter; absent metadata stays unknown. The icon uses the harness id (`providerId`).
 */
export function harnessEntries(rows: readonly HarnessModelsRow[]): ModelEntry[] {
  return rows.flatMap((row) =>
    row.models.map((model): ModelEntry => {
      const reasoning = reasoningChoices(model.reasoning ?? {});
      const efforts = reasoning.kind === ReasoningKindValue.Levels ? model.reasoning?.supportedEfforts.filter(effort => AI_REASONING_EFFORTS.some(known => known === effort)) ?? [] : [];
      const declaredDefault = model.reasoning?.defaultEffort;
      return {
        address: model.id,
        name: model.name,
        groupId: `harness:${row.harnessId}`,
        groupName: row.name,
        providerId: row.harnessId,
        efforts,
        defaultEffort: declaredDefault !== undefined && efforts.includes(declaredDefault) ? declaredDefault : null,
        reasoning: reasoning.kind,
        limits: harnessLimits(model.id, model.limits),
      };
    }),
  );
}

export type ModelGroup = { readonly id: string; readonly name: string; readonly entries: readonly ModelEntry[] };

/** One group per serving provider, by name; entries keep list order. */
export function groupEntries(entries: readonly ModelEntry[]): ModelGroup[] {
  const groups = new Map<string, { id: string; name: string; entries: ModelEntry[] }>();
  for (const entry of entries) {
    const group = groups.get(entry.groupId) ?? { id: entry.groupId, name: entry.groupName, entries: [] };
    group.entries.push(entry);
    groups.set(entry.groupId, group);
  }
  return [...groups.values()].sort((a, b) => a.name.localeCompare(b.name));
}

/** The same groups as `groupEntries`, the fullest first (then by name): the order of the filter chips and of the groups in the list. */
export function chipGroups(entries: readonly ModelEntry[]): ModelGroup[] {
  return groupEntries(entries).sort((a, b) => b.entries.length - a.entries.length || a.name.localeCompare(b.name));
}

/** The two chips that are not a provider: the viewer's favourites, and every model. */
export const FAVORITES_CHIP = "favorites";
export const ALL_CHIP = "all";

/**
 * What the list shows for a chip and a search: the models of the chip (all, the favourites, or one provider's) that hold every word typed,
 * grouped by provider in the order of `groups` (the favourites keep the order they were added within a group); groups with no match are left out.
 */
export function visibleGroups(entries: readonly ModelEntry[], groups: readonly ModelGroup[], chip: string, query: string, favorites: readonly string[]): ModelGroup[] {
  const base = chip === FAVORITES_CHIP ? favoriteEntries(entries, favorites) : chip === ALL_CHIP ? entries : (groups.find((group) => group.id === chip)?.entries ?? []);
  const found = new Set(filterEntries(base, query));
  return groups.flatMap((group) => {
    const rows = base.filter((entry) => entry.groupId === group.id && found.has(entry));
    return rows.length === 0 ? [] : [{ id: group.id, name: group.name, entries: rows }];
  });
}

/** The rows in the order they are drawn, group after group: Ctrl+1 to Ctrl+4 and the arrow keys follow it. */
export const displayOrder = (groups: readonly ModelGroup[]): ModelEntry[] => groups.flatMap((group) => group.entries);

/** The chip the selector opens on: the last one used when it still exists (Favorites only while there are favourites), else Favorites when there are some, else All. */
export function startChip(stored: string | null, groups: readonly ModelGroup[], favorites: readonly string[]): string {
  const hasFavorites = favorites.length > 0;
  if (stored !== null && (stored === ALL_CHIP || (stored === FAVORITES_CHIP && hasFavorites) || groups.some((group) => group.id === stored))) {
    return stored;
  }
  return hasFavorites ? FAVORITES_CHIP : ALL_CHIP;
}

/** The entries whose name or address holds every word typed (case does not matter). */
export function filterEntries(entries: readonly ModelEntry[], query: string): ModelEntry[] {
  const words = query.toLowerCase().split(/\s+/).filter((word) => word !== "");
  return entries.filter((entry) => words.every((word) => `${entry.name} ${entry.address} ${entry.groupName} ${entry.creatorName ?? ""}`.toLowerCase().includes(word)));
}

/** The favourites that are still offered, in the order they were added. */
export function favoriteEntries(entries: readonly ModelEntry[], favorites: readonly string[]): ModelEntry[] {
  return favorites.flatMap((address) => entries.filter((entry) => entry.address === address));
}

export const toggleFavorite = (favorites: readonly string[], address: string): string[] => (favorites.includes(address) ? favorites.filter((one) => one !== address) : [...favorites, address]);

/** The row a Ctrl+n key chooses (`1` to `4`), or null. */
export function shortcutIndex(key: string, rows: number): number | null {
  const position = /^[1-9]$/.test(key) ? Number(key) - 1 : -1;
  return position >= 0 && position < Math.min(SHORTCUT_COUNT, rows) ? position : null;
}

/**
 * The model a session runs when none is chosen, for the composer to name (it never says "Default model"): the choice, else the model the session's own settings resolve
 * (`agent.generation.text.model`), else the first model on offer. "" only when no model is offered at all.
 */
export function resolvedModel(chosen: string, effective: string | null, offered: readonly { readonly address: string }[]): string {
  if (chosen !== "") return chosen;
  if (effective !== null && effective !== "") return effective;
  return offered[0]?.address ?? "";
}

/** The level a model gets: the current one when it honours it, else its own default; "" for a model with no (or unknown) reasoning levels. */
export function carryEffort(entry: ModelEntry | undefined, current: string): string {
  if (entry === undefined || entry.efforts.length === 0) {
    return "";
  }
  if (entry.efforts.includes(current)) return current;
  const local = localReasoningChoice(current);
  return entry.efforts.some((effort) => effort === local) ? local : (entry.defaultEffort ?? "");
}

/** The short name of a model: the first word its group's models share ("Claude") is left out when three or more models start with it. */
export function shortName(entry: ModelEntry, group: ModelGroup | undefined): string {
  const first = entry.name.split(" ")[0] ?? "";
  const rest = entry.name.slice(first.length).trim();
  const shared = group !== undefined && group.entries.length >= 3 && group.entries.every((one) => one.name.startsWith(`${first} `));
  return shared && rest !== "" ? rest : entry.name;
}

// ── favourites, kept by the viewer ─────────────────────────────────────────────

export const FAVORITES_KEY = "agent-harness-model-favorites";

/** The favourite addresses of this browser; empty when the storage is missing, blocked or holds something else. */
export function loadFavorites(): string[] {
  try {
    const parsed: unknown = JSON.parse(globalThis.localStorage.getItem(FAVORITES_KEY) ?? "[]");
    return Array.isArray(parsed) ? parsed.filter((one): one is string => typeof one === "string") : [];
  } catch {
    return [];
  }
}

export function saveFavorites(favorites: readonly string[]): void {
  try {
    globalThis.localStorage.setItem(FAVORITES_KEY, JSON.stringify(favorites));
  } catch {
    // a blocked storage: the favourites last until the page is closed
  }
}

// ── the last filter chip, kept by the viewer ───────────────────────────────────

export const FILTER_KEY = "agent-harness-model-filter";

/** The storage key of a chip row: the composer's own (no `storageKey`), or one per `storageKey` so a form does not overwrite or adopt it. Favourites have no such key: one shared star list. */
export const chipKey = (storageKey: string | undefined): string => (storageKey === undefined ? FILTER_KEY : `${FILTER_KEY}:${storageKey}`);

/** The chip used last in this browser, or null when there is none or the storage is missing or blocked. */
export function loadChip(storageKey?: string): string | null {
  try {
    return globalThis.localStorage.getItem(chipKey(storageKey));
  } catch {
    return null;
  }
}

export function saveChip(chip: string, storageKey?: string): void {
  try {
    globalThis.localStorage.setItem(chipKey(storageKey), chip);
  } catch {
    // a blocked storage: the chip lasts until the page is closed
  }
}
