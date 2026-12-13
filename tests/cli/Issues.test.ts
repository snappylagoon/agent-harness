import { describe, expect, test } from "bun:test";

import { SERVER, cli } from "./Support";

const at = "2026-12-02T09:00:00.000Z";
const issue = { id: "iss_1", tenant: "default", projectId: "prj_1", sessionId: null, parentId: null, number: 1, title: "T", body: "", state: "open", closeReason: null, assigneeKind: null, assigneeRef: null, createdByKind: "person", createdByRef: "u1", externalRef: null, position: 0, labels: [], createdAt: at, updatedAt: at, closedAt: null };

describe("issues update", () => {
  test.each([
    { flags: ["--state", "closed", "--close-reason", "completed"], params: { issue_id: "iss_1", state: "closed", close_reason: "completed", expected_updated_at: at } },
    { flags: ["--assignee", "person:ana", "--label", "a", "--label", "b"], params: { issue_id: "iss_1", assignee: { kind: "person", ref: "ana" }, labels: ["a", "b"], expected_updated_at: at } },
    { flags: ["--assignee", "none"], params: { issue_id: "iss_1", assignee: null, expected_updated_at: at } },
  ])("$flags writes with the updated_at it read", async ({ flags, params }) => {
    const run = await cli(["issues", "update", "iss_1", ...flags, ...SERVER], { script: { "issues.get": issue, "issues.update": issue } });
    expect(run.code).toBe(0);
    expect(run.fake.calls.map((c) => c.method)).toEqual(["issues.get", "issues.update"]);
    expect(run.fake.calls[1]!.params).toEqual(params);
  });

  test("--expected-updated-at is passed as given and nothing is read first", async () => {
    const run = await cli(["issues", "update", "iss_1", "--title", "N", "--expected-updated-at", "2026-01-01T00:00:00.000Z", ...SERVER], { script: { "issues.update": issue } });
    expect(run.code).toBe(0);
    expect(run.fake.calls.map((c) => c.method)).toEqual(["issues.update"]);
    expect(run.fake.calls[0]!.params).toEqual({ issue_id: "iss_1", title: "N", expected_updated_at: "2026-01-01T00:00:00.000Z" });
  });

  test.each([[["update", "iss_1"]], [["update", "iss_1", "--state", "weird"]], [["update", "iss_1", "--assignee", "ana"]], [["list"]], [["create", "T"]]])("%p is a usage error and makes no call", async (argv) => {
    const run = await cli(["issues", ...argv, ...SERVER], { script: { "issues.get": issue } });
    expect(run.code).toBe(2);
    expect(run.fake.calls).toEqual([]);
  });
});
