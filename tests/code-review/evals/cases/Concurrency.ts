import { FindingCategory, FindingSeverity } from "../../../../packages/plugin-code-review/src/Names";
import { AnchorSide } from "../../../../packages/plugin-code-review/src/Anchor";
import { EvalGroup, EvalKind } from "../Types";
import type { EvalCase } from "../Types";
import { hunk, modified } from "./Diff";

// FindingCategory has no concurrency value: these bugs are filed as `bug`.
const saveFlag = hunk(1, 1, [
  " export async function saveAll(items: Item[]): Promise<void> {",
  "   for (const item of items) {",
  "-    await store.write(item);",
  "+    store.write(item);",
  "   }",
  "   await store.flush();",
  " }",
]);
const saveClean = hunk(1, 1, [
  " export async function saveAll(items: Item[]): Promise<void> {",
  "   for (const item of items) {",
  "-    store.write(item);",
  "+    await store.write(item);",
  "   }",
  "   await store.flush();",
  " }",
]);
const countFlag = hunk(1, 1, [
  " let inFlight = 0;",
  " ",
  " export async function track(job: () => Promise<void>): Promise<void> {",
  "-  inFlight += 1;",
  "+  const seen = inFlight;",
  "+  await job();",
  "+  inFlight = seen + 1;",
  " }",
]);
const countClean = hunk(1, 1, [
  " let inFlight = 0;",
  " ",
  " export async function track(job: () => Promise<void>): Promise<void> {",
  "-  inFlight += 1;",
  "+  await lock.runExclusive(async () => {",
  "+    inFlight += 1;",
  "+  });",
  " }",
]);

export const CONCURRENCY_CASES: readonly EvalCase[] = [
  {
    id: "unawaited_write_flag", group: EvalGroup.Concurrency, pairId: "unawaited_write", kind: EvalKind.Flag, file: modified("src/save.ts", saveFlag), diff: saveFlag,
    expect: { path: "src/save.ts", category: FindingCategory.Bug, startLine: 3, endLine: 3, side: AnchorSide.New, quote: "store.write(item);", severity: FindingSeverity.High },
  },
  { id: "unawaited_write_clean", group: EvalGroup.Concurrency, pairId: "unawaited_write", kind: EvalKind.Clean, file: modified("src/save.ts", saveClean), diff: saveClean },
  {
    id: "shared_counter_flag", group: EvalGroup.Concurrency, pairId: "shared_counter", kind: EvalKind.Flag, file: modified("src/counter.ts", countFlag), diff: countFlag,
    expect: {
      path: "src/counter.ts", category: FindingCategory.Bug, startLine: 4, endLine: 6, side: AnchorSide.New, severity: FindingSeverity.High,
      quote: "const seen = inFlight;\nawait job();\ninFlight = seen + 1;",
    },
  },
  { id: "shared_counter_clean", group: EvalGroup.Concurrency, pairId: "shared_counter", kind: EvalKind.Clean, file: modified("src/counter.ts", countClean), diff: countClean },
];
