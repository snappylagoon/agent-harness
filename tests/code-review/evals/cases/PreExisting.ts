import { FindingCategory, FindingSeverity } from "../../../../packages/plugin-code-review/src/Names";
import { AnchorSide } from "../../../../packages/plugin-code-review/src/Anchor";
import { EvalGroup, EvalKind } from "../Types";
import type { EvalCase } from "../Types";
import { hunk, modified } from "./Diff";

const rows = (rounding: string): string[] => [
  " export function pageCount(total: number, size: number): number {",
  `   return Math.${rounding}(total / size);`,
  " }",
  " ",
  " export function firstPage(): number {",
  "-  return 0;",
  "+  return 1;",
  " }",
];
const flag = hunk(1, 1, rows("floor"));
const clean = hunk(1, 1, rows("ceil"));

/** The bug sits in unchanged context lines next to the change. It anchors on the new side by its context lines. */
export const PRE_EXISTING_CASES: readonly EvalCase[] = [
  {
    id: "context_bug_flag", group: EvalGroup.PreExisting, pairId: "context_bug", kind: EvalKind.Flag, file: modified("src/paging.ts", flag), diff: flag,
    expect: { path: "src/paging.ts", category: FindingCategory.Bug, startLine: 2, endLine: 2, side: AnchorSide.New, quote: "return Math.floor(total / size);", severity: FindingSeverity.High },
  },
  { id: "context_bug_clean", group: EvalGroup.PreExisting, pairId: "context_bug", kind: EvalKind.Clean, file: modified("src/paging.ts", clean), diff: clean },
];
