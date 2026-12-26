import { describe, expect, test } from "bun:test";

import { AgentError } from "@agent-harness/client-sdk";
import { HistoryHit as ProtocolHistoryHit, HistorySource as ProtocolHistorySource, SearchMode as ProtocolSearchMode } from "@agent-harness/protocol";

import { capabilityBadges, chartRows, estimate, priceRows, sumCosts } from "@agent-harness/app/features/cost/Cost";
import { progressOf, splitPicked, uploadsReducer } from "@agent-harness/app/features/files/Uploads";
import type { UploadItem } from "@agent-harness/app/features/files/Uploads";
import { filterFacts, orderFacts, parseTags, sortFacts } from "@agent-harness/app/features/memory/Memory";
import type { Fact } from "@agent-harness/app/features/memory/Memory";
import { hitTarget, historyParams, memoryParams } from "@agent-harness/app/features/search/Search";
import type { HistoryHit, SearchForm } from "@agent-harness/app/features/search/Search";
import { assignmentReviewOn, memoryLabelsModeOf, parseSettings, showSetting, splitWarnings } from "@agent-harness/app/features/settings/Settings";
import { buildTree, failureOf, flatten, foldDeltas, nodesOfTurn, rowOfLine } from "@agent-harness/app/features/trace/Trace";
import type { TraceNode } from "@agent-harness/app/features/trace/Trace";
import { isRefusal } from "@agent-harness/app/lib/Errors";
import { hashParam, withQuery } from "@agent-harness/app/lib/Hash";
import { HISTORY_SOURCE_LIST, HistoryHitKind, SEARCH_MODES } from "@agent-harness/app/lib/Wire";


describe("wire tables of the app agree with the protocol", () => {
  test.each([
    ["search modes", [...SEARCH_MODES], ProtocolSearchMode.options],
    ["history sources", [...HISTORY_SOURCE_LIST], ProtocolHistorySource.options],
    ["history hit kinds", Object.values(HistoryHitKind), ProtocolHistoryHit.shape.kind.options],
  ])("%s", (_name, ours, theirs) => expect([...ours].sort()).toEqual([...theirs].sort()));
});

describe("attachments: the upload queue", () => {
  const added = uploadsReducer([], { type: "add", items: [{ id: "a", name: "a.txt", size: 30 }, { id: "b", name: "b.txt", size: 70 }] });

  test.each([
    ["queued", added.map((item) => item.status), ["queued", "queued"]],
    ["start", uploadsReducer(added, { type: "start", id: "a" }).map((item) => item.status), ["uploading", "queued"]],
    ["done", uploadsReducer(added, { type: "done", id: "a" }).map((item) => item.status), ["done", "queued"]],
    ["fail", uploadsReducer(added, { type: "fail", id: "b", error: "too big" }).map((item) => `${item.status}:${item.error}`), ["queued:null", "failed:too big"]],
    ["clear keeps what is still going", uploadsReducer(uploadsReducer(added, { type: "done", id: "a" }), { type: "clear" }).map((item) => item.id), ["b"]],
  ])("%s", (_name, got, want) => expect(got).toEqual(want));

  test.each<[string, UploadItem[], { finished: number; percent: number }]>([
    ["empty queue", [], { finished: 0, percent: 100 }],
    ["nothing sent", added, { finished: 0, percent: 0 }],
    ["by bytes of the finished files", uploadsReducer(added, { type: "done", id: "b" }), { finished: 1, percent: 70 }],
    ["failed counts as finished", uploadsReducer(uploadsReducer(added, { type: "done", id: "a" }), { type: "fail", id: "b", error: "x" }), { finished: 2, percent: 100 }],
  ])("progress: %s", (_name, items, want) => expect(progressOf(items)).toMatchObject(want));

  test("a path cannot be read by the page and is split out", () => {
    const file = new File(["x"], "x.txt");
    expect(splitPicked([file, "C:\\docs\\a.pdf"])).toEqual({ files: [file], unreadable: ["C:\\docs\\a.pdf"] });
  });

});

describe("search: the form becomes the params of the mode", () => {
  const form = (mode: SearchForm["mode"], text = " cat "): SearchForm => ({ mode, text, sources: ["turn_edges", "turn_summaries", "file_units"], limit: 10 });

  test.each([
    ["hybrid", { mode: "hybrid", query: "cat", limit: 10 }],
    ["semantic", { mode: "semantic", query: "cat", limit: 10 }],
    ["keyword", { mode: "keyword", query: "cat", limit: 10 }],
    ["grep", { mode: "grep", pattern: "cat", limit: 10 }],
    ["glob", { mode: "glob", glob: "cat", limit: 10 }],
  ] as const)("history, %s", (mode, want) => expect(historyParams(form(mode))).toEqual(want));

  test("sources are sent only when narrowed", () => {
    expect(historyParams({ ...form("keyword"), sources: ["file_units"] })).toMatchObject({ sources: ["file_units"] });
    expect(historyParams({ ...form("keyword"), sources: [] })).not.toHaveProperty("sources");
  });

  test.each([
    ["keyword", { mode: "keyword", text: "cat", limit: 10 }],
    ["grep", { mode: "grep", pattern: "cat", limit: 10 }],
    ["glob", { mode: "glob", glob: "cat", limit: 10 }],
  ] as const)("memory, %s", (mode, want) => expect(memoryParams(form(mode))).toEqual(want));

  const hit = (over: Partial<HistoryHit>): HistoryHit => ({ kind: "edge", sessionId: "s1", turnId: "t1", position: 2, edge: "first", fileId: null, unitIndex: null, fileName: null, unitLabel: null, path: "p", snippet: "", relevance: 1, semantic: false, ...over });

  test.each([
    ["first message", hit({}), { kind: "turn", label: "turn 2, first message" }],
    ["last message", hit({ edge: "last" }), { kind: "turn", label: "turn 2, last message" }],
    ["summary", hit({ kind: "turn_summary", edge: null }), { kind: "turn", label: "turn 2, summary" }],
    ["file page", hit({ kind: "file_unit", turnId: null, position: null, edge: null, fileId: "f1", unitIndex: 3, fileName: "report.pdf", unitLabel: "Page 4" }), { kind: "file", fileId: "f1", unitIndex: 3, label: "report.pdf, Page 4" }],
  ])("a hit cites: %s", (_name, input, want) => expect(hitTarget(input)).toMatchObject(want));
});

describe("memory browser", () => {
  const fact = (id: string, over: Partial<Fact>): Fact => ({ id, sessionId: "s", timelineId: "t", sourceTurnId: "x", kind: "fact", statement: id, agentRef: "a", sessionType: "chat", ownerId: "o", teamRef: null, supersededBy: null, createdAt: "2026-01-01T00:00:00.000Z", origin: "manual", createdBy: null, clusterId: null, tags: [], externalKey: null, embeddingModel: null, ...over });

  test("current facts first, newest first; replaced ones last", () => {
    const ordered = orderFacts([fact("old", { supersededBy: "new" }), fact("a", { createdAt: "2026-01-02T00:00:00.000Z" }), fact("b", { createdAt: "2026-01-03T00:00:00.000Z" })]);
    expect(ordered.map((entry) => entry.id)).toEqual(["b", "a", "old"]);
  });

  test.each([
    ["by statement", "CAT", ["cat"]],
    ["by kind", "decision", ["dog"]],
    ["by tag", "pet", ["cat", "dog"]],
    ["empty keeps all", " ", ["cat", "dog"]],
  ])("filter %s", (_name, text, want) => {
    const facts = [fact("cat", { statement: "cat", tags: ["pet"] }), fact("dog", { statement: "dog", kind: "decision", tags: ["pet"] })];
    expect(filterFacts(facts, text).map((entry) => entry.id)).toEqual(want);
  });

  test.each([
    [null, ["b", "a", "old"]],
    [{ key: "fact", dir: "asc" }, ["a", "b", "old"]],
    [{ key: "added", dir: "asc" }, ["old", "a", "b"]],
  ] as const)("sort %p", (sort, want) => {
    const facts = [fact("old", { supersededBy: "new", createdAt: "2025-01-01T00:00:00.000Z" }), fact("a", { createdAt: "2026-01-02T00:00:00.000Z" }), fact("b", { createdAt: "2026-01-03T00:00:00.000Z" })];
    expect(sortFacts(facts, sort).map((entry) => entry.id)).toEqual([...want]);
  });

  test.each([["a, b", ["a", "b"]], [" a ,, a ,b", ["a", "b"]], ["", []]])("tags %p", (text, want) => expect(parseTags(text)).toEqual(want));
});

describe("cost", () => {
  test("capabilities become badge texts, and the report becomes chart rows", () => {
    expect(capabilityBadges({ tools: true, files: false, vision: "image", context: 8000, empty: "", nested: {} })).toEqual(["tools", "vision: image", "context: 8000"]);
    expect(chartRows([{ key: null, costUsd: "0.0004", inputTokens: 1, outputTokens: 2 }, { key: "a", costUsd: null, inputTokens: 3, outputTokens: 4 }])).toEqual([
      { group: "all sessions", costUsd: 0.0004, inputTokens: 1, outputTokens: 2 },
      { group: "a", costUsd: 0, inputTokens: 3, outputTokens: 4 },
    ]);
  });

  const pricing = { prompt: "0.000001", completion: "0.000005", inputCacheRead: "0.0000001", overrides: [] };

  test("prices are shown per million tokens, and only those the model has", () => {
    expect(priceRows(pricing)).toEqual([
      { label: "Input", perMillion: "$1" },
      { label: "Output", perMillion: "$5" },
      { label: "Cached input read", perMillion: "$0.1" },
    ]);
    expect(priceRows(null)).toEqual([]);
  });

  test.each([
    ["1000 in, 500 out", pricing, 1000, 500, "0.0035"],
    ["a discount applies", { ...pricing, discount: 0.5 }, 1000, 500, "0.00175"],
    ["no completion price", { prompt: "0.1", overrides: [] }, 1, 1, null],
  ])("estimate: %s", (_name, price, input, output, want) => expect(estimate(price, input, output)).toBe(want));

  test.each([
    [["0.0004", "0.0004"], { total: "0.0008", unpriced: 0 }],
    [["0.1", null], { total: "0.1", unpriced: 1 }],
    [[null], { total: null, unpriced: 1 }],
    [[], { total: null, unpriced: 0 }],
  ])("sum of %p", (costs, want) => expect(sumCosts(costs)).toEqual(want));
});

describe("settings", () => {
  test.each([
    ["{\"a\":1}", true],
    ["[]", false],
    ["\"text\"", false],
    ["{oops", false],
  ])("settings text %p is accepted: %s", (text, ok) => expect(parseSettings(text).ok).toBe(ok));

  test.each([
    [undefined, "create"],
    [{ operations: { memory: { options: { labels: { mode: "existing" } } } } }, "existing"],
  ])("the label mode of %p is %p", (config, expected) => expect(memoryLabelsModeOf(config as never)).toBe(expected as never));

  test.each([
    [undefined, false],
    [{ delegation: { review: "off" } }, false],
    [{ delegation: { review: "reviewer" } }, true],
    [{ assignment: { review: "reviewer" } }, true],
    [{ assignment: { review: "off" } }, false],
    [{ assignment: { review: "off" }, delegation: { review: "reviewer" } }, false],
    [{ assignment: { review: "reviewer" }, delegation: { review: "off" } }, true],
  ])("the review setting of %p is on: %p", (config, expected) => expect(assignmentReviewOn(config as never)).toBe(expected));

  test("a value whose key names a secret is never shown", () => {
    expect(showSetting("provider.apiKey", "sk-1")).toBe("(hidden)");
    expect(showSetting("auth.token", "t")).toBe("(hidden)");
    expect(showSetting("agent.budget.maxSteps", 12)).toBe("12");
    expect(showSetting("agent.x", undefined)).toBe("(not set)");
  });

  test("warnings that name an experimental part are split out", () => {
    expect(splitWarnings(["plugin pi is experimental", "no embedding"])).toEqual({ experimental: ["plugin pi is experimental"], other: ["no embedding"] });
  });

  test.each([
    [new AgentError({ code: "token_scope_forbidden", message: "x" }), true],
    [new AgentError({ code: "memory_admin_forbidden", message: "x" }), true],
    [new AgentError({ code: "x", message: "x", status: 403 }), true],
    [new AgentError({ code: "session_not_found", message: "x" }), false],
    [new Error("boom"), false],
  ])("a refusal is told from another error: %#", (error, refused) => expect(isRefusal(error)).toBe(refused));
});

describe("trace", () => {
  const node = (id: string, parentId: string | null, at: string, over: Partial<TraceNode> = {}): TraceNode => ({ id, kind: "turn", parentId, sessionId: "s", turnId: "t1", at, endedAt: null, durationMs: null, title: id, data: {}, provenance: [], ...over });
  const nodes = [node("child2", "root", "2026-01-01T00:00:03Z"), node("root", null, "2026-01-01T00:00:00Z", { kind: "session", turnId: null }), node("child1", "root", "2026-01-01T00:00:01Z"), node("grand", "child1", "2026-01-01T00:00:02Z"), node("other", null, "2026-01-01T00:00:00Z", { turnId: "t2" })];

  test.each([
    [{ error: "boom" }, "boom"],
    [{ error: { message: "bad", stack: "at x" } }, "bad\nat x"],
    [{ state: "failed" }, "The step ended as failed"],
    [{ state: "succeeded" }, null],
    [{}, null],
  ])("failure of a step %#", (data, want) => expect(failureOf(node("n", null, "2026-01-01T00:00:00Z", { data }))).toBe(want));

  test("the nodes become a tree in the order they happened, with depth", () => {
    const rows = flatten(buildTree(nodes.filter((entry) => entry.id !== "other")));
    expect(rows.map((row) => `${row.depth}:${row.node.id}`)).toEqual(["0:root", "1:child1", "2:grand", "1:child2"]);
  });

  test("a node whose parent is missing is a root", () => {
    expect(buildTree([node("lost", "gone", "2026-01-01T00:00:00Z")]).map((entry) => entry.node.id)).toEqual(["lost"]);
  });

  test("the nodes of one turn keep their session above them", () => {
    expect(nodesOfTurn(nodes, "t1").map((entry) => entry.id).sort()).toEqual(["child1", "child2", "grand", "root"]);
    expect(nodesOfTurn(nodes, "t2").map((entry) => entry.id)).toEqual(["other"]);
  });

  test.each([
    [{ v: 1, c: "commit", e: { kind: "turn.started", seq: 1, at: "t", turnId: "x", step: 1 } }, { seq: 1, kind: "turn.started", detail: "{\n  \"step\": 1\n}" }],
    [{ v: 1, c: "observe", e: { kind: "model.delta", seq: 2, delta: { text: "Hi" } } }, { seq: 2, kind: "model.delta", detail: "Hi" }],
    ["not a line", { seq: null, kind: "unknown", detail: "not a line" }],
  ])("a trace line %#", (line, want) => expect(rowOfLine(line)).toMatchObject(want));

  test("adjacent deltas fold into one row", () => {
    const delta = (text: string) => rowOfLine({ v: 1, c: "observe", e: { kind: "model.delta", delta: { text } } });
    const rows = foldDeltas([delta("a"), delta("b"), rowOfLine({ v: 1, c: "commit", e: { kind: "turn.ended" } }), delta("c")]);
    expect(rows.map((row) => `${row.kind}:${row.detail}:${row.chunks}`)).toEqual(["model.delta:ab:2", "turn.ended::1", "model.delta:c:1"]);
  });
});

describe("address query", () => {
  test.each([
    ["#/files/f1?unit=3", "unit", "3"],
    ["#/files/f1", "unit", null],
    ["#/a?x=1&y=2", "y", "2"],
  ])("%s has %s = %p", (hash, name, want) => expect(hashParam(name, hash)).toBe(want));

  test("withQuery leaves out what is null", () => {
    expect(withQuery("/files/f1", { unit: 3, none: null, gone: undefined })).toBe("/files/f1?unit=3");
    expect(withQuery("/x", {})).toBe("/x");
  });
});
