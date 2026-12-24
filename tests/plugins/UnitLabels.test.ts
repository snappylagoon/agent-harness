import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

import { SelfEditReadOwner } from "../../packages/sessions/src/selfedit/ReadOwner";

const root = join(import.meta.dir, "..", "..");

// Every plugin that opens a unit through the storage seam names its owner,
// so a lease holder is never logged as "unlabelled".
const OWNERS: ReadonlyArray<readonly [string, readonly string[]]> = [
  ["packages/plugin-tools/src/Files.ts", ["files.open"]],
  ["packages/plugin-tools/src/Issues.ts", ["issues.open", "issues.reviewRequired"]],
  ["packages/plugin-tools/src/Memory.ts", ["memory.open"]],
  ["packages/plugin-tools/src/Timers.ts", ["timers.open"]],
  ["packages/plugin-tools/src/Worktrees.ts", ["worktrees.open"]],
  ["packages/plugin-task-board/src/TaskBoard.ts", ["task_board.open", "task_board.reviewRequired"]],
  ["packages/plugin-data/src/DataService.ts", ["data.service"]],
];

test.each(OWNERS)("%s opens its units with a label", (file, labels) => {
  const source = readFileSync(join(root, file), "utf8");
  const calls = [...source.matchAll(/\.unitOfWork\(([^)]*)\)/g)].map((m) => m[1]);
  expect(calls.map((c) => c.replace(/"/g, ""))).toEqual([...labels]);
  for (const label of labels) {
    expect(label).not.toBe("");
    expect(label).not.toBe("unlabelled");
  }
});

test("the self-edit read owner passes a label to the unit opener", async () => {
  const seen: Array<string | undefined> = [];
  const unit = { commit: async () => undefined, [Symbol.asyncDispose]: async () => undefined };
  const journal = {} as never;
  const owner = new SelfEditReadOwner(journal, (async (label?: string) => {
    seen.push(label);
    return unit;
  }) as never);
  await owner.read(async () => 1);
  expect(seen).toHaveLength(1);
  expect(seen[0]).toBeTruthy();
  expect(seen[0]).not.toBe("unlabelled");
});
