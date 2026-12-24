import { describe, expect, test } from "bun:test";

import { ForgeErrorCode } from "@agent-harness/plugin-projects/ForgeAdapter";
import { parseDetail, parsePrView, parseRateLimit, parseRollupChecks, parseThreadPage } from "@agent-harness/plugin-projects/GhForgeParse";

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
  test.each<[name: string, text: string, expected: unknown]>([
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
