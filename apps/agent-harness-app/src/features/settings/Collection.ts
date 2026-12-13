// The pure part of the collections of the settings screen (the Skills tab and the MCP servers tab): a search box, a choice between a list and a grid, and a
// button for a new one, over the items. What matches a search, and which view a person last chose.

export type CollectionView = "list" | "grid";

export const COLLECTION_VIEWS: readonly { readonly value: CollectionView; readonly label: string }[] = [
  { value: "list", label: "List view" },
  { value: "grid", label: "Grid view" },
];

/**
 * Whether an item matches what was typed: every word of the search is somewhere in one of the item's texts, in any order, ignoring case.
 * An empty search matches everything.
 */
export function matchesSearch(search: string, ...texts: readonly string[]): boolean {
  const words = search.toLowerCase().split(/\s+/).filter((word) => word !== "");
  const haystack = texts.join("\n").toLowerCase();
  return words.every((word) => haystack.includes(word));
}

/** The tools of one MCP server (null `server`: the built-in and plugin tools) with the tokens their definitions add to every request. */
export type ToolServerTotal = { readonly server: string | null; readonly tools: number; readonly tokens: number };

/** The tools added up per server, largest first (a tie by name), the tools of no server as one row with a null `server`. */
export function toolServerTotals(tools: readonly { readonly server: string | null; readonly tokens: number }[]): ToolServerTotal[] {
  const rows = new Map<string | null, { tools: number; tokens: number }>();
  for (const tool of tools) {
    const row = rows.get(tool.server) ?? { tools: 0, tokens: 0 };
    rows.set(tool.server, { tools: row.tools + 1, tokens: row.tokens + tool.tokens });
  }
  return [...rows].map(([server, row]) => ({ server, ...row })).sort((a, b) => b.tokens - a.tokens || (a.server ?? "").localeCompare(b.server ?? ""));
}

const STORAGE_PREFIX = "agent-harness-app.collection.";

/** The storage key of a collection's view. */
export const viewStorageKey = (key: string): string => STORAGE_PREFIX + key;

type Store = Pick<Storage, "getItem" | "setItem">;

/** The browser's storage, or null where there is none or it is blocked (reading it can throw). */
const browserStore = (): Store | null => {
  try {
    return window.localStorage;
  } catch {
    return null;
  }
};

/** The view a person chose for a collection last time, `list` when none or when the storage is missing or blocked. */
export function readView(key: string, store: Store | null = browserStore()): CollectionView {
  try {
    const stored = store?.getItem(viewStorageKey(key));
    return stored === "grid" ? "grid" : "list";
  } catch {
    return "list";
  }
}

/** Remember the choice; the choice holds until the window closes when the storage cannot keep it. */
export function writeView(key: string, view: CollectionView, store: Store | null = browserStore()): void {
  try {
    store?.setItem(viewStorageKey(key), view);
  } catch {
    // not stored
  }
}
