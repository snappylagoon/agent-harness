import { describe, expect, test } from "bun:test";

import { reviewCandidate, reviewJournal } from "../../scripts/selfedit/LogReview";
import { protectedTouched } from "../../scripts/selfedit/Protected";

const finding = { session: "s1", turn: "t1", rule: "turn.open", message: "never settled" };

describe("reviewCandidate", () => {
  test.each([
    ["an error line fails", ["api: error EADDRINUSE 127.0.0.1"], undefined, false, 1],
    ["an allowed busy line passes", ["api: warn database is busy, retrying"], undefined, true, 0],
    ["a warn level line is counted, not failed", ['{"level":"warn","msg":"slow"}'], undefined, true, 0],
    ["a json error level fails", ['{"level":"error","msg":"boom"}'], undefined, false, 1],
    ["a clean log passes", ["api: listening"], undefined, true, 0],
    ["a journal finding fails", ["api: listening"], { findings: [finding], warnings: [], ok: false }, false, 0],
  ])("%s", (_name, logLines, journal, ok, errorCount) => {
    const review = reviewCandidate({ logLines, journal });
    expect([review.ok, review.errorCount]).toEqual([ok, errorCount]);
  });

  test("warnings are counted", () => {
    expect(reviewCandidate({ logLines: ['{"level":"warn","msg":"a"}', "api: warn b"] }).warnCount).toBe(2);
  });

  test("a journal finding is a problem line", () => {
    expect(reviewJournal({ findings: [finding], warnings: [], ok: false })[0]).toContain("[turn.open] session s1 turn t1: never settled");
  });
});

describe("protectedTouched", () => {
  test.each([
    ["the policy file", "config/self-edit.policy.yaml", true],
    ["the golden runner", "scripts/Golden.ts", true],
    ["a guard", "tests/guards/Naming.test.ts", true],
    ["a shipped agent", "config/agents/core-builder.yaml", true],
    ["a Windows separator", "packages\\host\\src\\BuiltinHooks.ts", true],
    ["an ordinary file", "packages/core/src/Names.ts", false],
    ["a similar name", "docs/SELF_EDIT.md", false],
  ])("%s", (_name, path, hit) => {
    expect(protectedTouched([path])).toEqual(hit ? [path] : []);
  });
});
