
export type CollectionView = "list" | "grid";

export const COLLECTION_VIEWS: readonly { readonly value: CollectionView; readonly label: string }[] = [
  { value: "list", label: "List view" },
  { value: "grid", label: "Grid view" },
];

export function matchesSearch(search: string, ...texts: readonly string[]): boolean {
  const words = search.toLowerCase().split(/\s+/).filter((word) => word !== "");
  const haystack = texts.join("\n").toLowerCase();
  return words.every((word) => haystack.includes(word));
}

export type ToolServerTotal = { readonly server: string | null; readonly tools: number; readonly tokens: number };

export function toolServerTotals(tools: readonly { readonly server: string | null; readonly tokens: number }[]): ToolServerTotal[] {
  const rows = new Map<string | null, { tools: number; tokens: number }>();
  for (const tool of tools) {
    const row = rows.get(tool.server) ?? { tools: 0, tokens: 0 };
    rows.set(tool.server, { tools: row.tools + 1, tokens: row.tokens + tool.tokens });
  }
  return [...rows].map(([server, row]) => ({ server, ...row })).sort((a, b) => b.tokens - a.tokens || (a.server ?? "").localeCompare(b.server ?? ""));
}

const STORAGE_PREFIX = "agent-harness-app.collection.";

export const viewStorageKey = (key: string): string => STORAGE_PREFIX + key;

type Store = Pick<Storage, "getItem" | "setItem">;

const browserStore = (): Store | null => {
  try {
    return window.localStorage;
  } catch {
    return null;
  }
};

export function readView(key: string, store: Store | null = browserStore()): CollectionView {
  try {
    const stored = store?.getItem(viewStorageKey(key));
    return stored === "grid" ? "grid" : "list";
  } catch {
    return "list";
  }
}

export function writeView(key: string, view: CollectionView, store: Store | null = browserStore()): void {
  try {
    store?.setItem(viewStorageKey(key), view);
  } catch {
  }
}
