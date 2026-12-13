import { describe, expect, test } from "bun:test";

import { dedupeKeys, sameRepo } from "@agent-harness/plugin-projects/Dedupe";
import type { ProbeResult } from "@agent-harness/plugin-projects/Probe";

// Dedupe keys: the same repo by any key, a linked worktree against its main checkout (docs/PROJECTS.md).

const repo = (root: string, mainCheckout: string | null = null): ProbeResult => ({ kind: "repo", root, branch: "main", defaultBranch: "main", linkedWorktree: mainCheckout !== null, mainCheckout });
const none: ProbeResult = { kind: "not-repo", bare: false };

describe("dedupeKeys", () => {
  test("separators, trailing slash and (on Windows) case are normalised", () => {
    const keys = dedupeKeys("/work/Repo/", repo("/work/Repo"));
    expect(keys.path).toBe(keys.toplevel as string);
    expect(keys.path.endsWith("/")).toBe(false);
    expect(keys.path).not.toContain("\\");
  });

  test("a plain folder has no top level and no main checkout", () => {
    expect(dedupeKeys("/work/plain", none)).toMatchObject({ toplevel: null, mainCheckout: null });
  });
});

describe("sameRepo", () => {
  const main = dedupeKeys("/work/main", repo("/work/main"));
  test.each<[what: string, a: ReturnType<typeof dedupeKeys>, b: ReturnType<typeof dedupeKeys>, same: boolean]>([
    ["the same path", main, dedupeKeys("/work/main", repo("/work/main")), true],
    ["a subfolder's repo against its top level", dedupeKeys("/work/main/src", repo("/work/main")), main, true],
    ["a linked worktree against its main checkout", dedupeKeys("/work/wt", repo("/work/wt", "/work/main")), main, true],
    ["two worktrees of one main", dedupeKeys("/work/wt1", repo("/work/wt1", "/work/main")), dedupeKeys("/work/wt2", repo("/work/wt2", "/work/main")), true],
    ["two different repos", main, dedupeKeys("/work/other", repo("/work/other")), false],
    ["two plain folders", dedupeKeys("/a", none), dedupeKeys("/b", none), false],
  ])("%s", (_what, a, b, same) => {
    expect(sameRepo(a, b)).toBe(same);
  });
});
