import { FileStatus } from "../../../../packages/plugin-code-review/src/Names";

export function hunk(oldStart: number, newStart: number, rows: readonly string[]): string {
  const oldCount = rows.filter((r) => !r.startsWith("+")).length;
  const newCount = rows.filter((r) => !r.startsWith("-")).length;
  return [`@@ -${oldStart},${oldCount} +${newStart},${newCount} @@`, ...rows].join("\n");
}

export const modified = (path: string, diff: string): { path: string; status: FileStatus; size: number } => ({ path, status: FileStatus.Modified, size: diff.length });
