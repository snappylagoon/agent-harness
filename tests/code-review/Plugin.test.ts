import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { createHost } from "@agent-harness/host";
import { parsePluginCollection } from "@agent-harness/core";
import { findingsManifest, itemsManifest, reviewsManifest, CODE_REVIEW_PLUGIN, REVIEW_TOOL } from "@agent-harness/plugin-code-review";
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
