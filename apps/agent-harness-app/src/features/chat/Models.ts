import { AI_REASONING_EFFORTS, LOCAL_REASONING_CHOICES, ReasoningChoiceKind as ReasoningKindValue, localReasoningChoice, providerDisplayName, reasoningChoices } from "@agent-harness/core/ModelSelection";
import type { ReasoningChoiceKind, ReasoningChoiceState } from "@agent-harness/core/ModelSelection";
export { ReasoningChoiceKind } from "@agent-harness/core/ModelSelection";

export const EFFORT_SCALE = LOCAL_REASONING_CHOICES;
export type Effort = (typeof EFFORT_SCALE)[number];

const EFFORT_LABEL: Readonly<Record<Effort, string>> = { off: "Off", low: "Low", medium: "Medium", high: "High", xhigh: "xHigh" };

const isEffort = (value: unknown): value is Effort => EFFORT_SCALE.some((effort) => effort === value);

export const effortLabel = (effort: string, native = false): string => {
  if (native && !isEffort(effort)) return effort.charAt(0).toUpperCase() + effort.slice(1);
  const local = localReasoningChoice(effort);
  return isEffort(local) ? EFFORT_LABEL[local] : effort;
};

export const SHORTCUT_COUNT = 4;

export type OfferingLike = {
  readonly address: string;
  readonly name: string | null;
  readonly providerId: string;
  readonly lab?: { readonly id: string; readonly name: string } | null;
  readonly capabilities: Readonly<Record<string, unknown>>;
};

export type ModelEntry = {
  readonly address: string;
  readonly name: string;
  readonly groupId: string;
  readonly groupName: string;
  readonly providerId?: string;
  readonly labId?: string;
  readonly creatorName?: string;
  readonly efforts: readonly string[];
  readonly defaultEffort: string | null;
  readonly reasoning: ReasoningKind;
};

export type ReasoningKind = ReasoningChoiceKind;

const asRecord = (value: unknown): Record<string, unknown> => (typeof value === "object" && value !== null ? (value as Record<string, unknown>) : {});

export function reasoningOf(capabilities: Readonly<Record<string, unknown>>): ReasoningChoiceState {
  return reasoningChoices(asRecord(asRecord(capabilities["input"])["reasoning"]));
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
  };
}

export type HarnessModelsRow = {
  readonly harnessId: string;
  readonly name: string;
  readonly models: readonly { readonly id: string; readonly name: string; readonly isDefault: boolean; readonly reasoning?: { readonly supportedEfforts: readonly string[]; readonly defaultEffort?: string } }[];
};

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
      };
    }),
  );
}

export type ModelGroup = { readonly id: string; readonly name: string; readonly entries: readonly ModelEntry[] };

export function groupEntries(entries: readonly ModelEntry[]): ModelGroup[] {
  const groups = new Map<string, { id: string; name: string; entries: ModelEntry[] }>();
  for (const entry of entries) {
    const group = groups.get(entry.groupId) ?? { id: entry.groupId, name: entry.groupName, entries: [] };
    group.entries.push(entry);
    groups.set(entry.groupId, group);
  }
  return [...groups.values()].sort((a, b) => a.name.localeCompare(b.name));
}

export function chipGroups(entries: readonly ModelEntry[]): ModelGroup[] {
  return groupEntries(entries).sort((a, b) => b.entries.length - a.entries.length || a.name.localeCompare(b.name));
}

export const FAVORITES_CHIP = "favorites";
export const ALL_CHIP = "all";

export function visibleGroups(entries: readonly ModelEntry[], groups: readonly ModelGroup[], chip: string, query: string, favorites: readonly string[]): ModelGroup[] {
  const base = chip === FAVORITES_CHIP ? favoriteEntries(entries, favorites) : chip === ALL_CHIP ? entries : (groups.find((group) => group.id === chip)?.entries ?? []);
  const found = new Set(filterEntries(base, query));
  return groups.flatMap((group) => {
    const rows = base.filter((entry) => entry.groupId === group.id && found.has(entry));
    return rows.length === 0 ? [] : [{ id: group.id, name: group.name, entries: rows }];
  });
}

export const displayOrder = (groups: readonly ModelGroup[]): ModelEntry[] => groups.flatMap((group) => group.entries);

export function startChip(stored: string | null, groups: readonly ModelGroup[], favorites: readonly string[]): string {
  const hasFavorites = favorites.length > 0;
  if (stored !== null && (stored === ALL_CHIP || (stored === FAVORITES_CHIP && hasFavorites) || groups.some((group) => group.id === stored))) {
    return stored;
  }
  return hasFavorites ? FAVORITES_CHIP : ALL_CHIP;
}

export function filterEntries(entries: readonly ModelEntry[], query: string): ModelEntry[] {
  const words = query.toLowerCase().split(/\s+/).filter((word) => word !== "");
  return entries.filter((entry) => words.every((word) => `${entry.name} ${entry.address} ${entry.groupName} ${entry.creatorName ?? ""}`.toLowerCase().includes(word)));
}

export function favoriteEntries(entries: readonly ModelEntry[], favorites: readonly string[]): ModelEntry[] {
  return favorites.flatMap((address) => entries.filter((entry) => entry.address === address));
}

export const toggleFavorite = (favorites: readonly string[], address: string): string[] => (favorites.includes(address) ? favorites.filter((one) => one !== address) : [...favorites, address]);

export function shortcutIndex(key: string, rows: number): number | null {
  const position = /^[1-9]$/.test(key) ? Number(key) - 1 : -1;
  return position >= 0 && position < Math.min(SHORTCUT_COUNT, rows) ? position : null;
}

export function resolvedModel(chosen: string, effective: string | null, offered: readonly { readonly address: string }[]): string {
  if (chosen !== "") return chosen;
  if (effective !== null && effective !== "") return effective;
  return offered[0]?.address ?? "";
}

export function carryEffort(entry: ModelEntry | undefined, current: string): string {
  if (entry === undefined || entry.efforts.length === 0) {
    return "";
  }
  if (entry.efforts.includes(current)) return current;
  const local = localReasoningChoice(current);
  return entry.efforts.some((effort) => effort === local) ? local : (entry.defaultEffort ?? "");
}

export function shortName(entry: ModelEntry, group: ModelGroup | undefined): string {
  const first = entry.name.split(" ")[0] ?? "";
  const rest = entry.name.slice(first.length).trim();
  const shared = group !== undefined && group.entries.length >= 3 && group.entries.every((one) => one.name.startsWith(`${first} `));
  return shared && rest !== "" ? rest : entry.name;
}


export const FAVORITES_KEY = "agent-harness-model-favorites";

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
  }
}


export const FILTER_KEY = "agent-harness-model-filter";

export const chipKey = (storageKey: string | undefined): string => (storageKey === undefined ? FILTER_KEY : `${FILTER_KEY}:${storageKey}`);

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
  }
}
