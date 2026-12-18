import { FindingCategory, FindingSeverity } from "../../../../packages/plugin-code-review/src/Names";
import { AnchorSide } from "../../../../packages/plugin-code-review/src/Anchor";
import { EvalGroup, EvalKind } from "../Types";
import type { EvalCase } from "../Types";
import { hunk, modified } from "./Diff";

const GUARD = '  if (amount <= 0 || amount > from.balance) throw new Error("invalid amount");';
const removedFlag = hunk(1, 1, [
  " export function transfer(from: Account, to: Account, amount: number): void {",
  `-${GUARD}`,
  "   from.balance -= amount;",
  "   to.balance += amount;",
  " }",
]);
const movedClean = hunk(1, 1, [
  " export function transfer(from: Account, to: Account, amount: number): void {",
  `-${GUARD}`,
  "+  assertValidAmount(from, amount);",
  "   from.balance -= amount;",
  "   to.balance += amount;",
  " }",
]);

/** The bug is a deleted line, so it is anchored on the OLD side: the range is in old-file lines. */
export const REMOVED_BEHAVIOR_CASES: readonly EvalCase[] = [
  {
    id: "deleted_guard_flag", group: EvalGroup.RemovedBehavior, pairId: "deleted_guard", kind: EvalKind.Flag, file: modified("src/transfer.ts", removedFlag), diff: removedFlag,
    expect: { path: "src/transfer.ts", category: FindingCategory.Bug, startLine: 2, endLine: 2, side: AnchorSide.Old, quote: GUARD.trim(), severity: FindingSeverity.High },
  },
  { id: "deleted_guard_clean", group: EvalGroup.RemovedBehavior, pairId: "deleted_guard", kind: EvalKind.Clean, file: modified("src/transfer.ts", movedClean), diff: movedClean },
];
