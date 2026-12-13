import type { IProjectTypeMatch } from "./Entries";
import type { Registry } from "./Registry";
import type { IProjectTypeEntry } from "./Entries";

/** What `detectProjectType` found: the match of the first type that claimed the folder (null: none did), and the types that threw. */
export interface IProjectTypeDetection {
  readonly match: (IProjectTypeMatch & { readonly type: string }) | null;
  readonly skipped: readonly { readonly type: string; readonly error: string }[];
}

/**
 * Asks the project types in priority order (lower first, ties in registration order) and returns the first non-null match with the id
 * of the type. A type that throws is skipped and reported, never fatal: a broken plugin must not stop a folder from being detected.
 */
export async function detectProjectType(registry: Registry<IProjectTypeEntry>, path: string): Promise<IProjectTypeDetection> {
  const rows = registry
    .list()
    .map((row, index) => ({ row, index }))
    .sort((a, b) => (a.row.entry.priority ?? 100) - (b.row.entry.priority ?? 100) || a.index - b.index);
  const skipped: { type: string; error: string }[] = [];
  for (const { row } of rows) {
    try {
      const match = await row.entry.detect(path);
      if (match) {
        return { match: { ...match, type: row.id }, skipped };
      }
    } catch (error) {
      skipped.push({ type: row.id, error: error instanceof Error ? error.message : String(error) });
    }
  }
  return { match: null, skipped };
}
