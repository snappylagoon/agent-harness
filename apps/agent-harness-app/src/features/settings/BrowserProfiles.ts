// The pure part of the browser profiles list in Settings (docs/BROWSER_PROFILES.md): search, order and the words of a row.

import { BrowserAccessProfileMode } from "../../../../../packages/core/src/BrowserProfiles";

/** A profile as the list needs it (the wire's view, in camelCase). */
export type ProfileRow = { readonly id: string; readonly name: string; readonly description: string; readonly mode: BrowserAccessProfileMode; readonly patterns: readonly string[] };

/** The rows that match the search (case-insensitive, on the name, the description and the patterns); an empty search keeps all. */
export function filterProfiles<T extends ProfileRow>(rows: readonly T[], search: string): T[] {
  const needle = search.trim().toLowerCase();
  if (needle === "") return [...rows];
  return rows.filter((row) => [row.name, row.description, ...row.patterns].some((text) => text.toLowerCase().includes(needle)));
}

/** By name, ignoring case; the id breaks a tie so the order is stable. */
export function sortProfiles<T extends ProfileRow>(rows: readonly T[]): T[] {
  return [...rows].sort((a, b) => a.name.toLowerCase().localeCompare(b.name.toLowerCase()) || a.id.localeCompare(b.id));
}

/** `Allow list` or `Deny list`. */
export const modeLabel = (mode: BrowserAccessProfileMode): string => (mode === BrowserAccessProfileMode.AllowList ? "Allow list" : "Deny list");

/** The count of a row: `12 patterns`, `1 pattern`, `no patterns`. */
export function patternCountLabel(row: Pick<ProfileRow, "patterns">): string {
  const count = row.patterns.length;
  return count === 0 ? "no patterns" : `${count} ${count === 1 ? "pattern" : "patterns"}`;
}

/** The row's second line: `Deny list, 3 patterns`. */
export const rowLabel = (row: ProfileRow): string => `${modeLabel(row.mode)}, ${patternCountLabel(row)}`;
