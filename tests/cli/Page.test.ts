import { describe, expect, test } from "bun:test";

import type { Script } from "@agent-harness/client-sdk/testing";

import { SERVER, cli } from "./Support";

// The paging flags of every paged list: --limit and --cursor reach the wire, a next cursor is announced, --all follows it.

const session = (id: string) => ({ id, agentRef: "default", sessionType: "chat", title: id, state: "active", createdAt: "x", updatedAt: "x", ownerId: "u1", tenant: "default" });
const waiting = (askId: string) => ({ sessionId: "ses_1", turnId: "trn_1", turnState: "awaiting_approval", kind: "approval", askId, tool: "shell", input: {}, title: "Run", description: "" });
const run = (id: string) => ({ id, sessionId: "ses_1", timelineId: "tl_1", turnId: null, aspect: "a", operation: "op_title", trigger: "manual", status: "ok", skipReason: null, decidedBy: "executor", startedAt: "x", finishedAt: null, attemptCount: 1, usage: { promptTokens: 1, completionTokens: 1, totalTokens: 2 }, costUsd: "0" });
const tombstone = (id: string) => ({ id });

type Case = { readonly name: string; readonly argv: readonly string[]; readonly method: keyof Script; readonly item: (id: string) => Record<string, unknown>; readonly base: Record<string, unknown> };

const CASES: readonly Case[] = [
  { name: "sessions ls", argv: ["sessions", "ls"], method: "sessions.list", item: session, base: {} },
  { name: "sessions operations list", argv: ["sessions", "operations", "list", "ses_1"], method: "sessions.operations.list", item: run, base: { session_id: "ses_1" } },
  { name: "approvals ls", argv: ["approvals", "ls"], method: "approvals.waiting", item: waiting, base: {} },
  { name: "memory tombstones ls", argv: ["memory", "tombstones", "ls"], method: "memory.admin.tombstones.list", item: tombstone, base: {} },
];

/** Two pages: the first (no cursor) holds `a` and points to `c2`; the one after `c2` holds `b` and is the last. */
const twoPages = (c: Case): Script => ({
  [c.method]: (params: { cursor?: string }) => (params.cursor === undefined ? { items: [c.item("a")], nextCursor: "c2" } : { items: [c.item("b")], nextCursor: null }),
});

describe.each(CASES)("$name", (c) => {
  test("--limit and --cursor reach the wire, and a next cursor is announced", async () => {
    const ran = await cli([...c.argv, "--limit", "1", ...SERVER], { script: twoPages(c) });
    expect(ran.code).toBe(0);
    expect(ran.fake.calls.map((call) => call.params)).toEqual([{ ...c.base, limit: 1 }]);
    expect(ran.err).toContain("more: --cursor c2");
    const next = await cli([...c.argv, "--cursor", "c2", ...SERVER], { script: twoPages(c) });
    expect(next.fake.calls.map((call) => call.params)).toEqual([{ ...c.base, cursor: "c2" }]);
    expect(next.err).not.toContain("more:");
  });

  test("--all follows the cursor and merges the pages", async () => {
    const ran = await cli([...c.argv, "--all", "--limit", "1", ...SERVER, "--json"], { script: twoPages(c) });
    expect(ran.code).toBe(0);
    expect(ran.fake.calls.map((call) => call.params)).toEqual([
      { ...c.base, limit: 1 },
      { ...c.base, limit: 1, cursor: "c2" },
    ]);
    const merged = ran.json() as { items: unknown[]; nextCursor: string | null };
    expect(merged.items).toHaveLength(2);
    expect(JSON.stringify(merged.items)).toMatch(/"a".*"b"/);
    expect(merged.nextCursor).toBeNull();
  });
});

describe("paging flags, refused", () => {
  test.each([["0"], ["-1"], ["1.5"]])("--limit %s is a usage error", async (limit) => {
    const ran = await cli(["sessions", "ls", "--limit", limit, ...SERVER], { script: twoPages(CASES[0]!) });
    expect(ran.code).toBe(2);
    expect(ran.fake.calls).toEqual([]);
  });

  test("approvals ls <session> does not page", async () => {
    const ran = await cli(["approvals", "ls", "ses_1", "--all", ...SERVER], { script: {} });
    expect(ran.code).toBe(2);
    expect(ran.fake.calls).toEqual([]);
  });
});
