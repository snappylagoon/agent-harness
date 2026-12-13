// The pure part of the entity picker: what a click does to the value, which names of the value the list does not know, and which rows show.

/** Rendered rows at most; a longer list shows a "type to search" hint and the search reaches all of it. */
export const ROW_CAP = 100;

/** The value after a click on `id` in multiple mode: added at the end, or removed when it is there. */
export const toggleValue = (values: readonly string[], id: string): string[] => (values.includes(id) ? values.filter((one) => one !== id) : [...values, id]);

/** The value without its last name (Backspace in the empty search). */
export const dropLast = (values: readonly string[]): string[] => values.slice(0, -1);

/** The names of the value the list lacks (`allowUnknown`: shown as warnings and kept on save). Without `allowUnknown` there are none to show. */
export const unknownOf = (values: readonly string[], ids: readonly string[], allowUnknown: boolean): string[] => (allowUnknown ? values.filter((one) => !ids.includes(one)) : []);

export type Row = { readonly id: string; readonly searchText: string };

/** The rows a query leaves, at most `cap`, and whether more matched than are shown. Every word of the query must be in the row's text. */
export function visibleRows<T extends Row>(items: readonly T[], query: string, cap: number = ROW_CAP): { readonly rows: T[]; readonly more: boolean } {
  const words = query.toLowerCase().split(/\s+/).filter((word) => word !== "");
  const hits = words.length === 0 ? items : items.filter((item) => words.every((word) => item.searchText.toLowerCase().includes(word)));
  return { rows: hits.slice(0, cap), more: hits.length > cap };
}
