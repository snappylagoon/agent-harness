import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";

// The board does not poll: the issue.* events invalidate `keys.issues.all` (rows in BusRefresh.test.ts), so the issues query has no interval.
test("the board's issues query has no refetch interval and no poll timing is exported", () => {
  const source = readFileSync(new URL("../../apps/agent-harness-app/src/features/board/useBoard.ts", import.meta.url), "utf8");
  expect(source).not.toContain("refetchInterval");
  expect(source).not.toContain("boardTiming");
});
