import { expect, test } from "bun:test";

import { AiErrorCode } from "@agent-harness/core/ErrorCodes";
import { RemoveBlockerKind as B, branchOutcomeLines, removeOffer, removeParams } from "@agent-harness/app/features/workspaces/RemovePreflight";
import type { RemoveBlockerKind, RemoveItem } from "@agent-harness/app/features/workspaces/RemovePreflight";

const clean: RemoveItem = { name: "t", sessions: [], repos: [{ name: "api", branch: "t", dirty: false, unmerged: false }] };
const dirty: RemoveItem = { ...clean, repos: [{ name: "api", branch: "t", dirty: true, unmerged: true }] };
const used: RemoveItem = { ...clean, sessions: ["s1"] };
const fail = (code: string, details: Record<string, unknown> | null = null) => ({ code, message: "host", details });

const offers: [string, RemoveItem, ReturnType<typeof fail> | null, boolean, boolean, RemoveBlockerKind[]][] = [
  ["clean", clean, null, true, false, []],
  ["dirty and unmerged", dirty, null, true, true, [B.Dirty, B.Unmerged]],
  ["in use by a session", used, null, false, false, [B.InUse]],
  ["in use by the refusal", clean, fail(AiErrorCode.WorktreeInUse), false, false, [B.InUse]],
  ["a protected path", dirty, fail(AiErrorCode.ProtectedPath), false, true, [B.Dirty, B.Unmerged, B.Protected]],
  ["at risk without details", clean, fail(AiErrorCode.WorktreeAtRisk), true, true, [B.AtRisk]],
];

test.each(offers)("offer: %s", (_label, item, failure, canForce, forceNeeded, kinds) => {
  const offer = removeOffer(item, failure);
  expect(offer.canForce).toBe(canForce);
  expect(offer.forceNeeded).toBe(forceNeeded);
  expect(offer.blockers.map((blocker) => blocker.kind)).toEqual(kinds);
});

test("rows say what is at stake", () => {
  expect(removeOffer(dirty).blockers.map((blocker) => blocker.text)).toEqual(["api: uncommitted changes", "api: commits no other branch has"]);
});

test("at-risk files come from the refusal details", () => {
  const offer = removeOffer(clean, fail(AiErrorCode.WorktreeAtRisk, { atRisk: [{ repo: "api", files: [".env"] }], complete: true }));
  expect(offer.blockers).toEqual([{ kind: B.AtRisk, repo: "api", text: "api: ignored files with no copy", files: [".env"] }]);
});

test("removeParams sends force only when true", () => {
  expect(removeParams("p", "t", false)).toEqual({ projectId: "p", name: "t" });
  expect(removeParams("p", "t", true)).toEqual({ projectId: "p", name: "t", force: true });
});

test("branch outcome lines", () => {
  const lines = branchOutcomeLines([
    { repo: "api", branch: { name: "t", deleted: true } },
    { repo: "web", branch: { name: "t", kept: true, reason: "unmerged" } },
  ]);
  expect(lines).toEqual(["api (t): branch deleted", "web (t): branch kept: The branch has commits that no other branch has."]);
});
