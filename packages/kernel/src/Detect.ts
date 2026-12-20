import type { IProjectTypeMatch } from "./Entries";
import type { Registry } from "./Registry";
import type { IProjectTypeEntry } from "./Entries";

export interface IProjectTypeDetection {
  readonly match: (IProjectTypeMatch & { readonly type: string }) | null;
  readonly skipped: readonly { readonly type: string; readonly error: string }[];
}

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
