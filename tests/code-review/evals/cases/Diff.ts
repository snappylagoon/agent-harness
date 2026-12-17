import { FileStatus } from "../../../../packages/plugin-code-review/src/Names";

/**
 * One hunk of a unified diff. Each row starts with its mark: a space (context), `+` (added) or `-` (deleted). The `@@` header counts
 * are computed from the rows, so only the two start lines are written by hand.
 */
export function hunk(oldStart: number, newStart: number, rows: readonly string[]): string {
  const oldCount = rows.filter((r) => !r.startsWith("+")).length;
  const newCount = rows.filter((r) => !r.startsWith("-")).length;
  return [`@@ -${oldStart},${oldCount} +${newStart},${newCount} @@`, ...rows].join("\n");
}

export const modified = (path: string, diff: string): { path: string; status: FileStatus; size: number } => ({ path, status: FileStatus.Modified, size: diff.length });
