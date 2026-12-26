import { expect, test } from "bun:test";

import { SetupOutcome, setupResultLine, setupRuns } from "@agent-harness/app/features/workspaces/WorkspaceSetup";
import type { CreatedRepoLike, SetupPlan, SetupState } from "@agent-harness/app/features/workspaces/WorkspaceSetup";

const repo = (state: SetupState, extra: Partial<CreatedRepoLike> = {}): CreatedRepoLike => ({
  name: "api",
  path: "/w/t/api",
  mode: "worktree",
  created: true,
  setup: { state, command: state === "none" ? null : "bun i", hash: state === "approved" ? "h" : null },
  ...extra,
});

const run = { repo: "api", cwd: "/w/t/api", command: "bun i" };
const plans: [string, CreatedRepoLike, boolean, SetupPlan][] = [
  ["approved runs", repo("approved"), false, { approve: [], run: [{ ...run, hash: "h" }] }],
  ["needs approval, not ticked", repo("needs_approval"), false, { approve: [], run: [] }],
  ["needs approval, ticked", repo("needs_approval"), true, { approve: [{ repo: "api", command: "bun i" }], run: [{ ...run, hash: null }] }],
  ["refused", repo("refused"), true, { approve: [], run: [] }],
  ["none", repo("none"), true, { approve: [], run: [] }],
  ["not created in this call", repo("approved", { created: false }), true, { approve: [], run: [] }],
  ["a link", repo("approved", { mode: "linked" }), true, { approve: [], run: [] }],
];

test.each(plans)("plan: %s", (_label, item, approved, expected) => {
  expect(setupRuns({ repos: [item] }, approved)).toEqual(expected);
});

const lines: [string, CreatedRepoLike, string[], SetupOutcome | null][] = [
  ["ran", repo("approved"), ["api"], SetupOutcome.Ran],
  ["not approved", repo("needs_approval"), [], SetupOutcome.NotApproved],
  ["refused", repo("refused"), [], SetupOutcome.Refused],
  ["none has no line", repo("none"), [], null],
];

test.each(lines)("result line: %s", (_label, item, started, outcome) => {
  expect(setupResultLine({ repos: [item] }, started).map((line) => line.outcome)).toEqual(outcome === null ? [] : [outcome]);
});
