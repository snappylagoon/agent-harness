import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { createHost } from "@agent-harness/host";
import { parsePluginCollection } from "@agent-harness/core";
import { findingsManifest, itemsManifest, reviewsManifest, CODE_REVIEW_PLUGIN, GATE_STATUS_CONTEXT, REVIEW_TOOL } from "@agent-harness/plugin-code-review";
import { gatesManifest } from "../../packages/plugin-code-review/src/Manifest";
import type { Context } from "@agent-harness/kernel";

// The plugin `code-review` in a real host (libSQL file): the manifests parse, and the tool `review` runs a review from start to its final state.

const dir = mkdtempSync(join(tmpdir(), "code-review-"));
let host: Awaited<ReturnType<typeof createHost>>;
let call: (input: Record<string, unknown>) => Promise<Record<string, any>>;

const DIFF = ["@@ -1,3 +1,4 @@", " const a = 1;", "-const b = 2;", "+const b = 3;", "+const c = null.x;", " return a;"].join("\n");
const SESSION = "0123456789abcdef0123456789abcdef";

beforeAll(async () => {
  host = await createHost({
    plugins: [
      { id: "clock", module: "@agent-harness/plugin-clock/System" },
      { id: "storage", module: "@agent-harness/plugin-storage/Storage", options: { url: `libsql:${dir.replaceAll("\\", "/")}/c.db` } },
      { id: "data", module: "@agent-harness/plugin-data/Data", options: {} },
      { id: "code-review", module: "@agent-harness/plugin-code-review/CodeReview", options: {} },
    ] as never,
    loops: { recovery: false },
  } as never);
  const entry = (host.kernel.root as unknown as Context).tools.require(REVIEW_TOOL);
  call = async (input) => {
    const out = await entry.handler(input, { signal: new AbortController().signal, extras: { conversationId: SESSION } });
    return JSON.parse(out as string);
  };
});

afterAll(async () => {
  await host?.dispose();
  try {
    rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  } catch {
    // a file the OS still holds
  }
});

test("the manifests parse", () => {
  for (const manifest of [reviewsManifest(), itemsManifest(), findingsManifest(), gatesManifest()]) {
    expect(parsePluginCollection(manifest, CODE_REVIEW_PLUGIN)).toMatchObject({ ok: true });
  }
});

test("a review runs from start to complete, with anchoring, dedupe and triage", async () => {
  const started = await call({
    op: "start",
    mode: "range",
    base: "main",
    head: "feature",
    title: "PR 1",
    files: [
      { path: "src/a.ts", status: "modified", diff: DIFF },
      { path: "src/b.ts", status: "added", diff: DIFF },
      { path: "logo.png", status: "added", diff: "", binary: true },
      { path: "src/gone.ts", status: "deleted", diff: "" },
    ],
  });
  expect(started).toMatchObject({ state: "running", selected: 2 });
  expect(started.excluded).toEqual([{ path: "logo.png", reason: "binary" }, { path: "src/gone.ts", reason: "deleted" }]);
  const id = started.review_id as string;

  const finding = { path: "src/a.ts", content: "null dereference", existing_code: "const c = null.x;", category: "bug", severity: "high" };
  const filed = await call({
    op: "file",
    review_id: id,
    findings: [finding, { ...finding, content: "same thing, other words" }, { ...finding, path: "src/other.ts" }, { path: "src/a.ts" }],
  });
  expect(filed.filed).toHaveLength(1);
  expect(filed.filed[0]).toMatchObject({ path: "src/a.ts", start_line: 3, end_line: 3, located: true });
  expect(filed.duplicates).toHaveLength(1);
  expect(filed.refused.map((r: { error: string }) => r.error)).toEqual(["src/other.ts is not a reviewed file of this review", "content is required"]);

  expect(await call({ op: "done", review_id: id, path: "src/a.ts", state: "DONE" })).toMatchObject({ item: "completed", review: "running" });
  expect(await call({ op: "done", review_id: id, path: "src/a.ts", state: "DONE" })).toMatchObject({ item_applied: false });
  expect(await call({ op: "done", review_id: id, path: "src/b.ts", state: "FAILED", failure_class: "timeout" })).toMatchObject({ item: "failed", review: "partial" });

  const read = await call({ op: "read", review_id: id });
  expect(read.review).toMatchObject({ state: "partial", final: true });
  expect(read.confirmed_findings).toContain("src/a.ts:3-3 [high/bug] null dereference");
  expect(read.report).toContain("Coverage: 1 of 2 files reviewed, 1 failed, 2 excluded.");

  const findingId = read.findings[0].id as string;
  expect(await call({ op: "triage", finding_id: findingId, state: "confirmed" })).toMatchObject({ state: "confirmed" });
  expect(await call({ op: "triage", finding_id: findingId, state: "pending" })).toMatchObject({ error: expect.stringContaining("reopen in confirmed") });
  expect(await call({ op: "triage", finding_id: findingId, state: "removed" })).toMatchObject({ error: expect.stringContaining("cannot be set to removed") });
});

test("a finished review refuses new findings; finish sweeps open files; cancel ends a running review", async () => {
  const files = [{ path: "src/a.ts", status: "modified", diff: DIFF }, { path: "src/b.ts", status: "modified", diff: DIFF }];
  const first = (await call({ op: "start", files })).review_id as string;
  await call({ op: "done", review_id: first, path: "src/a.ts", state: "DONE" });
  expect(await call({ op: "finish", review_id: first, failure_class: "budget" })).toMatchObject({ review: "partial", swept: 1 });
  expect(await call({ op: "file", review_id: first, findings: [] })).toMatchObject({ error: expect.stringContaining("is partial") });

  const second = (await call({ op: "start", files })).review_id as string;
  expect(await call({ op: "cancel", review_id: second })).toMatchObject({ review: "cancelled", swept: 2 });
  expect(await call({ op: "cancel", review_id: second })).toMatchObject({ error: expect.stringContaining("cancel in cancelled") });
});

test("a call needs a chat or a project, and a start with no files is refused", async () => {
  const entry = (host.kernel.root as unknown as Context).tools.require(REVIEW_TOOL);
  const out = JSON.parse((await entry.handler({ op: "read", review_id: "x" }, { signal: new AbortController().signal })) as string);
  expect(out.error).toContain("project_id");
  expect(await call({ op: "start", files: [] })).toMatchObject({ error: "files is required for op start" });
  expect(await call({ op: "nonsense" })).toMatchObject({ error: expect.stringContaining("op must be one of") });
});

// ---- depth, finding fields, the merge gate, the waiver and the memory across pushes ----

const FILES = [{ path: "src/a.ts", status: "modified", diff: DIFF }];
const HIGH = { path: "src/a.ts", content: "null dereference", existing_code: "const c = null.x;", category: "bug", severity: "high" };

/** A one-file review run to complete, with the given findings filed. */
async function completed(base: string, head: string, findings: Record<string, unknown>[] = []): Promise<string> {
  const id = (await call({ op: "start", mode: "range", base, head, files: FILES })).review_id as string;
  if (findings.length > 0) await call({ op: "file", review_id: id, findings });
  await call({ op: "done", review_id: id, path: "src/a.ts", state: "DONE" });
  return id;
}

test.each([
  { depth: undefined, expected: { depth: "standard" } },
  { depth: "quick", expected: { depth: "quick" } },
  { depth: "bogus", expected: { error: expect.stringContaining("depth must be one of") } },
])("start with depth $depth", async ({ depth, expected }) => {
  expect(await call({ op: "start", files: FILES, ...(depth === undefined ? {} : { depth }) })).toMatchObject(expected);
});

test("a finding keeps its failure scenario, flags and verdict; a bad verdict or reason is dropped", async () => {
  const id = (await call({ op: "start", files: FILES })).review_id as string;
  await call({ op: "file", review_id: id, findings: [{ ...HIGH, failure_scenario: "x is null", pre_existing: true, blocking: true, blocking_reason: "finding", verdict: "plausible" }] });
  const [f] = (await call({ op: "read", review_id: id })).findings;
  expect(f).toMatchObject({ failure_scenario: "x is null", pre_existing: true, blocking: true, blocking_reason: "finding", verdict: "plausible", revises: "" });
  const other = (await call({ op: "start", files: FILES })).review_id as string;
  await call({ op: "file", review_id: other, findings: [{ ...HIGH, verdict: "sure", blocking_reason: "nope" }] });
  expect((await call({ op: "read", review_id: other })).findings[0]).toMatchObject({ verdict: "", blocking: false, blocking_reason: "" });
});

test("verify keeps a verdict and a model flag only adds a block", async () => {
  const id = await completed("pr-v", "v1", [HIGH]);
  const findingId = (await call({ op: "read", review_id: id })).findings[0].id as string;
  const out = await call({ op: "verify", review_id: id, verdicts: [{ finding_id: findingId, verdict: "confirmed", blocking: false }, { finding_id: "nope", verdict: "confirmed" }, { finding_id: findingId, verdict: "maybe" }] });
  expect(out.updated).toEqual([{ id: findingId, verdict: "confirmed" }]);
  expect(out.refused).toHaveLength(2);
  expect((await call({ op: "read", review_id: id })).findings[0]).toMatchObject({ verdict: "confirmed", blocking: false });
});

test("the gate fails closed on a cancelled review and on one that is not final", async () => {
  const running = (await call({ op: "start", base: "pr-e", head: "e1", files: FILES })).review_id as string;
  expect(await call({ op: "gate", review_id: running })).toMatchObject({ gate: "error", status: { state: "error" } });
  await call({ op: "cancel", review_id: running });
  expect(await call({ op: "gate", review_id: running })).toMatchObject({ gate: "error", status: { state: "error", context: GATE_STATUS_CONTEXT } });
  expect(await call({ op: "gate", review_id: "rv-missing" })).toMatchObject({ error: expect.stringContaining("no review") });
});

test("a clean complete review passes and one with a high finding is blocked", async () => {
  expect(await call({ op: "gate", review_id: await completed("pr-g1", "g1") })).toMatchObject({ gate: "passed", status: { state: "success" } });
  expect(await call({ op: "gate", review_id: await completed("pr-g2", "g2", [HIGH]) })).toMatchObject({ gate: "blocked", reasons: ["finding"], status: { state: "failure" } });
});

test("a partial review is not a plain approval: it passes only with the files named, and a missing head is an error", async () => {
  const id = (await call({ op: "start", base: "pr-p", head: "p1", files: [...FILES, { path: "src/b.ts", status: "modified", diff: DIFF }] })).review_id as string;
  await call({ op: "done", review_id: id, path: "src/a.ts", state: "DONE" });
  await call({ op: "finish", review_id: id, failure_class: "budget" });
  const out = await call({ op: "gate", review_id: id });
  expect(out.gate).toBe("passed");
  expect(out.reasons).toEqual([]);
  const none = await completed("pr-p2", "");
  expect(await call({ op: "gate", review_id: none })).toMatchObject({ gate: "error", status: { state: "error" } });
});

test.each([
  { name: "an empty reason", args: { reason: "  ", actor: "ada" }, error: "a waiver needs a reason" },
  { name: "no actor", args: { reason: "known", actor: "" }, error: "a waiver needs an actor" },
  { name: "another head", args: { reason: "known", actor: "ada", head_sha: "other" }, error: "does not apply" },
])("waive refuses $name", async ({ args, error }) => {
  const id = await completed("pr-w0", "w0", [HIGH]);
  await call({ op: "gate", review_id: id });
  expect(await call({ op: "waive", review_id: id, ...args })).toMatchObject({ error: expect.stringContaining(error) });
});

test("waive needs a blocked gate, records actor and time, holds for that head only", async () => {
  const id = await completed("pr-w", "w1", [HIGH]);
  expect(await call({ op: "waive", review_id: id, reason: "known", actor: "ada" })).toMatchObject({ error: expect.stringContaining("evaluate it first") });
  expect(await call({ op: "gate", review_id: id })).toMatchObject({ gate: "blocked" });
  const waived = await call({ op: "waive", review_id: id, reason: " accepted risk ", actor: "ada", head_sha: "w1" });
  expect(waived).toMatchObject({ gate: "waived", head_sha: "w1", waiver: { actor: "ada", reason: "accepted risk" }, status: { state: "success" } });
  expect(Number.isNaN(Date.parse(waived.waiver.at))).toBe(false);
  expect(await call({ op: "gate", review_id: id })).toMatchObject({ gate: "waived" });
  expect(await call({ op: "waive", review_id: id, reason: "again", actor: "bob" })).toMatchObject({ error: expect.stringContaining("only a blocked gate") });
  const next = await completed("pr-w-next", "w2", [HIGH]);
  expect(await call({ op: "gate", review_id: next })).toMatchObject({ gate: "blocked", head_sha: "w2", waiver: null });
});

test("a finding found again revises the earlier one and stays; one not found again in a complete review of a new head is resolved", async () => {
  const first = await completed("pr-c", "c1", [HIGH]);
  await call({ op: "finish", review_id: first });
  const firstId = (await call({ op: "read", review_id: first })).findings[0].id as string;

  const second = (await call({ op: "start", mode: "range", base: "pr-c", head: "c2", files: FILES })).review_id as string;
  const filed = await call({ op: "file", review_id: second, findings: [HIGH] });
  expect(filed.filed[0].revises).toBe(firstId);
  await call({ op: "done", review_id: second, path: "src/a.ts", state: "DONE" });
  expect((await call({ op: "finish", review_id: second })).carry_over).toEqual({ resolved: 0, suppressed: 0 });
  expect((await call({ op: "read", review_id: first })).findings[0].state).toBe("pending");

  const third = await completed("pr-c", "c3");
  expect((await call({ op: "finish", review_id: third })).carry_over.resolved).toBe(2);
  expect((await call({ op: "read", review_id: first })).findings[0].state).toBe("removed");
});

test("post_plan plans comments from the existing ones and posts nothing", async () => {
  const id = await completed("pr-post", "t1", [HIGH]);
  const plan = await call({ op: "post_plan", review_id: id, existing_comments: [{ id: "c9", body: "a human comment", authored_by_plugin: false }] });
  expect(plan.create).toHaveLength(1);
  expect(plan.create[0]).toMatchObject({ path: "src/a.ts", line: 3 });
  expect(plan.update).toEqual([]);
});
