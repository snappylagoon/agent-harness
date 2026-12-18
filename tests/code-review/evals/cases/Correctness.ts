import { FindingCategory, FindingSeverity } from "../../../../packages/plugin-code-review/src/Names";
import { AnchorSide } from "../../../../packages/plugin-code-review/src/Anchor";
import { EvalGroup, EvalKind } from "../Types";
import type { EvalCase } from "../Types";
import { hunk, modified } from "./Diff";

const sumFlag = hunk(1, 1, [
  " export function total(items: number[]): number {",
  "   let sum = 0;",
  "-  for (let i = 0; i < items.length; i++) {",
  "+  for (let i = 0; i <= items.length; i++) {",
  "     sum += items[i]!;",
  "   }",
  "   return sum;",
  " }",
]);
const sumClean = hunk(1, 1, [
  " export function total(items: number[]): number {",
  "   let sum = 0;",
  "-  for (let i = 0; i < items.length - 1; i++) {",
  "+  for (let i = 0; i < items.length; i++) {",
  "     sum += items[i]!;",
  "   }",
  "   return sum;",
  " }",
]);
const nameFlag = hunk(1, 1, [
  " export function displayName(user: User | undefined): string {",
  '-  return user?.profile?.name ?? "anonymous";',
  "+  return user.profile.name;",
  " }",
]);
const nameClean = hunk(1, 1, [
  " export function displayName(user: User | undefined): string {",
  '-  return user ? user.profile.name : "";',
  '+  return user?.profile?.name ?? "anonymous";',
  " }",
]);
const voteFlag = hunk(1, 1, [
  " export function canVote(age: number): boolean {",
  "-  return age >= 18;",
  "+  return age > 18;",
  " }",
]);
const voteClean = hunk(1, 1, [
  " export function canVote(age: number): boolean {",
  "-  return age > 17;",
  "+  return age >= 18;",
  " }",
]);

export const CORRECTNESS_CASES: readonly EvalCase[] = [
  {
    id: "off_by_one_flag", group: EvalGroup.Correctness, pairId: "off_by_one", kind: EvalKind.Flag, file: modified("src/sum.ts", sumFlag), diff: sumFlag,
    expect: { path: "src/sum.ts", category: FindingCategory.Bug, startLine: 3, endLine: 3, side: AnchorSide.New, quote: "for (let i = 0; i <= items.length; i++) {", severity: FindingSeverity.High },
  },
  { id: "off_by_one_clean", group: EvalGroup.Correctness, pairId: "off_by_one", kind: EvalKind.Clean, file: modified("src/sum.ts", sumClean), diff: sumClean },
  {
    id: "null_deref_flag", group: EvalGroup.Correctness, pairId: "null_deref", kind: EvalKind.Flag, file: modified("src/user.ts", nameFlag), diff: nameFlag,
    expect: { path: "src/user.ts", category: FindingCategory.Bug, startLine: 2, endLine: 2, side: AnchorSide.New, quote: "return user.profile.name;", severity: FindingSeverity.High },
  },
  { id: "null_deref_clean", group: EvalGroup.Correctness, pairId: "null_deref", kind: EvalKind.Clean, file: modified("src/user.ts", nameClean), diff: nameClean },
  {
    id: "wrong_operator_flag", group: EvalGroup.Correctness, pairId: "wrong_operator", kind: EvalKind.Flag, file: modified("src/vote.ts", voteFlag), diff: voteFlag,
    expect: { path: "src/vote.ts", category: FindingCategory.Bug, startLine: 2, endLine: 2, side: AnchorSide.New, quote: "return age > 18;", severity: FindingSeverity.Medium },
  },
  { id: "wrong_operator_clean", group: EvalGroup.Correctness, pairId: "wrong_operator", kind: EvalKind.Clean, file: modified("src/vote.ts", voteClean), diff: voteClean },
];
