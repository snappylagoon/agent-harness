
import { BrowserAccessProfileMode } from "../../../../../packages/core/src/BrowserProfiles";

export { BrowserAccessProfileMode };

export type ProfileRow = { readonly id: string; readonly name: string; readonly description: string; readonly mode: BrowserAccessProfileMode; readonly patterns: readonly string[] };

export function filterProfiles<T extends ProfileRow>(rows: readonly T[], search: string): T[] {
  const needle = search.trim().toLowerCase();
  if (needle === "") return [...rows];
  return rows.filter((row) => [row.name, row.description, ...row.patterns].some((text) => text.toLowerCase().includes(needle)));
}

export function sortProfiles<T extends ProfileRow>(rows: readonly T[]): T[] {
  return [...rows].sort((a, b) => a.name.toLowerCase().localeCompare(b.name.toLowerCase()) || a.id.localeCompare(b.id));
}

export const modeLabel = (mode: BrowserAccessProfileMode): string => (mode === BrowserAccessProfileMode.AllowList ? "Allow list" : "Deny list");

export function patternCountLabel(row: Pick<ProfileRow, "patterns">): string {
  const count = row.patterns.length;
  return count === 0 ? "no patterns" : `${count} ${count === 1 ? "pattern" : "patterns"}`;
}

export const rowLabel = (row: ProfileRow): string => `${modeLabel(row.mode)}, ${patternCountLabel(row)}`;
