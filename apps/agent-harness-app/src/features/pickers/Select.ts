
export const ROW_CAP = 100;

export const toggleValue = (values: readonly string[], id: string): string[] => (values.includes(id) ? values.filter((one) => one !== id) : [...values, id]);

export const dropLast = (values: readonly string[]): string[] => values.slice(0, -1);

export const unknownOf = (values: readonly string[], ids: readonly string[], allowUnknown: boolean): string[] => (allowUnknown ? values.filter((one) => !ids.includes(one)) : []);

export type Row = { readonly id: string; readonly searchText: string };

export function visibleRows<T extends Row>(items: readonly T[], query: string, cap: number = ROW_CAP): { readonly rows: T[]; readonly more: boolean } {
  const words = query.toLowerCase().split(/\s+/).filter((word) => word !== "");
  const hits = words.length === 0 ? items : items.filter((item) => words.every((word) => item.searchText.toLowerCase().includes(word)));
  return { rows: hits.slice(0, cap), more: hits.length > cap };
}
