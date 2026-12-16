import { afterAll, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { FileSetupApprovalStore, setupApprovalStore, setupHash } from "@agent-harness/sessions/services/SetupApprovals";

const dir = mkdtempSync(join(tmpdir(), "setup-approvals-"));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

test("the hash is the sha256 of the trimmed text", () => {
  expect(setupHash("  make\n")).toBe(setupHash("make"));
  expect(setupHash("make")).toMatch(/^[0-9a-f]{64}$/);
  expect(setupHash("make")).not.toBe(setupHash("make all"));
});

test("a new store object on the same file sees the approvals", () => {
  const file = join(dir, "a.json");
  new FileSetupApprovalStore(file).add("p", "api", "h1");
  const again = new FileSetupApprovalStore(file);
  expect(again.has("p", "api", "h1")).toBe(true);
  expect(again.has("p", "web", "h1")).toBe(false);
  expect(again.has("q", "api", "h1")).toBe(false);
  expect(again.has("p", "api", "h2")).toBe(false);
});

test("a missing or corrupt file means no approvals, and add repairs it", () => {
  const file = join(dir, "bad.json");
  const store = new FileSetupApprovalStore(file);
  expect(store.has("p", "api", "h")).toBe(false);
  writeFileSync(file, "{not json");
  expect(store.has("p", "api", "h")).toBe(false);
  store.add("p", "api", "h");
  expect(store.has("p", "api", "h")).toBe(true);
});

test("one store per resolved path", () => {
  expect(setupApprovalStore(join(dir, "x.json"))).toBe(setupApprovalStore(join(dir, ".", "x.json")));
});
