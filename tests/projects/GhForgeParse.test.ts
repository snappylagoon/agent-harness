import { describe, expect, test } from "bun:test";

import { ForgeErrorCode } from "@agent-harness/plugin-projects/ForgeAdapter";
import type { IRateLimit } from "@agent-harness/plugin-projects/GhForgeParse";
import { buildPrStack, parseDetail, parsePrView, parseRateLimit, parseRollupChecks, parseThreadPage } from "@agent-harness/plugin-projects/GhForgeParse";

import { fixture, withNextPage } from "./helpers/Fixtures";

describe("parseDetail", () => {
  const { detail, threadsPage } = parseDetail(fixture("pr-detail.json"));

  test("the pull request maps graphql fields, with full counts", () => {
    expect(detail.pr).toMatchObject({
      number: 7,
      state: "OPEN",
      author: "ana",
      headRef: "feature/x",
      baseRef: "main",
      linkedIssues: [{ number: 3, url: "https://github.com/acme/app/issues/3" }],
      mergeStateStatus: "UNSTABLE",
      reviewDecision: "CHANGES_REQUESTED",
      counts: { passing: 2, failing: 1, pending: 1, unresolvedThreads: 1, totalComments: 4, humanComments: 2, botComments: 2 },
    });
    expect(detail.stack).toBeNull();
  });

  test("checks: a CheckRun and a StatusContext map to status and conclusion", () => {
    expect(detail.checks.map((c) => [c.id, c.status, c.conclusion, c.appName])).toEqual([
      ["CI:build", "completed", "success", "CI"],
      ["CI:lint", "completed", "failure", "CI"],
      ["CI:e2e", "in_progress", null, "CI"],
      [":legacy/deploy", "completed", "success", undefined],
    ]);
    expect(detail.checks[0]).toMatchObject({ durationMs: 90_000, detailsUrl: "https://ci/1" });
  });

  test("threads: review threads first, then plain comments", () => {
    expect(detail.threads.map((t) => [t.id, t.kind, t.isResolved, t.comments.length])).toEqual([["T1", "review", false, 2], ["T2", "review", true, 1], ["I1", "issue", false, 1]]);
  });

  test.each([
    ["the last page", fixture("pr-detail.json"), false],
    ["another page follows", withNextPage(fixture("pr-detail.json")), true],
  ])("thread paging: %s", (_name, text, hasNext) => {
    expect(parseDetail(text).threadsPage).toEqual({ hasNextPage: hasNext, endCursor: "Y1" });
    expect(threadsPage.hasNextPage).toBe(false);
  });

  test("a missing pull request is not_found; unreadable output is bad_output", () => {
    expect(() => parseDetail(fixture("pr-detail-not-found.json"))).toThrow(expect.objectContaining({ code: ForgeErrorCode.NotFound }));
    expect(() => parseDetail("nope")).toThrow(expect.objectContaining({ code: ForgeErrorCode.BadOutput }));
    expect(() => parseDetail("{}")).toThrow(expect.objectContaining({ code: ForgeErrorCode.BadOutput }));
  });
});

describe("parseThreadPage", () => {
  test("reads the threads and the paging state of a follow-up page", () => {
    const { threads, page } = parseThreadPage(fixture("pr-threads-page2.json"));
    expect(threads.map((t) => t.id)).toEqual(["T3"]);
    expect(page).toEqual({ hasNextPage: false, endCursor: "Y2" });
  });
});

describe("parseRateLimit", () => {
  test.each<[name: string, text: string, expected: IRateLimit | null]>([
    ["present", fixture("pr-detail.json"), { remaining: 4990, resetAt: "2026-12-24T12:00:00Z" }],
    ["absent", '{"data":{}}', null],
    ["unreadable", "nope", null],
  ])("%s", (_name, text, expected) => {
    expect(parseRateLimit(text)).toEqual(expected);
  });
});

describe("parsePrView", () => {
  test("check counts come from the rollup; thread and comment counts are 0", () => {
    expect(parsePrView(fixture("pr-view-rollup.json"))).toMatchObject({ number: 7, linkedIssues: [{ number: 3 }], counts: { passing: 2, failing: 1, pending: 2, unresolvedThreads: 0, totalComments: 0 } });
  });

  test("a rollup node that is not finished has no completion time", () => {
    const checks = parseRollupChecks(JSON.parse(fixture("pr-view-rollup.json")).statusCheckRollup);
    expect(checks.filter((c) => c.status !== "completed").map((c) => [c.id, c.status, c.completedAt])).toEqual([["CI:e2e", "in_progress", undefined], ["CD:deploy", "queued", undefined]]);
  });

  test("no rollup at all gives zero counts", () => {
    const view = { ...JSON.parse(fixture("pr-view-rollup.json")), statusCheckRollup: undefined };
    expect(parsePrView(JSON.stringify(view)).counts).toMatchObject({ passing: 0, failing: 0, pending: 0 });
  });
});

describe("buildPrStack", () => {
  type N = [number, string, string, string?];
  const member = ([number, head, base, state]: N, isCurrent = false) => ({ number, title: `t${String(number)}`, state: (state ?? "OPEN") as "OPEN", url: `u${String(number)}`, headRef: head, baseRef: base, isCurrent });
  const run = (current: N, others: N[]) => buildPrStack(member(current, true), others.map((n) => member(n)));

  test.each<[name: string, current: N, others: N[], members: number[] | null, position: number]>([
    ["a single PR is not a stack", [7, "b7", "main"], [[8, "b8", "main"]], null, 0],
    ["no candidates", [7, "b7", "main"], [], null, 0],
    ["2 of 4 with a merged parent", [2, "b2", "b1"], [[1, "b1", "main", "MERGED"], [3, "b3", "b2"], [4, "b4", "b3"]], [1, 2, 3, 4], 2],
    ["the tip of a chain", [3, "b3", "b2"], [[2, "b2", "b1"], [1, "b1", "main"]], [1, 2, 3], 3],
    ["two children end the walk down", [1, "b1", "main"], [[2, "b2", "b1"], [3, "b3", "b1"]], null, 0],
    ["two children of the parent keep the current branch", [2, "b2", "b1"], [[1, "b1", "main"], [3, "b3", "b1"]], [1, 2], 2],
    ["a branch cycle ends safely", [1, "a", "b"], [[2, "b", "a"]], [2, 1], 2],
    ["a PR on its own head branch", [1, "a", "a"], [], null, 0],
  ])("%s", (_name, current, others, members, position) => {
    const stack = run(current, others);
    expect(stack?.members.map((m) => m.number) ?? null).toEqual(members);
    if (stack !== null) expect([stack.position, stack.size, stack.key]).toEqual([position, members?.length ?? 0, String(members?.[0])]);
  });

  test("the detail answer carries the stack and tolerates missing or malformed candidates", () => {
    const base = JSON.parse(fixture("pr-detail.json")) as { data: { repository: Record<string, unknown> } };
    const withNodes = (nodes: unknown): string => JSON.stringify({ data: { repository: { ...base.data.repository, stackCandidates: nodes } } });
    const chain = withNodes({ nodes: [{ number: 6, title: "base", url: "u6", state: "MERGED", isDraft: false, headRefName: "main2", baseRefName: "main" }, { number: 8, title: "up", url: "u8", state: "OPEN", isDraft: true, headRefName: "b8", baseRefName: "feature/x" }] });
    expect(parseDetail(chain).detail.stack?.members.map((m) => [m.number, m.state, m.isCurrent])).toEqual([[7, "OPEN", true], [8, "DRAFT", false]]);
    for (const bad of [undefined, null, {}, { nodes: null }, { nodes: [null, 3, { number: "x" }] }]) expect(parseDetail(withNodes(bad)).detail.stack).toBeNull();
  });
});
