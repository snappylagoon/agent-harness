import { describe, expect, test } from "bun:test";

import { SERVER, cli } from "./Support";

const at = "2026-12-02T09:00:00.000Z";
const project = { id: "prj_1", tenant: "default", ownerId: "u1", name: "Shop", slug: "shop", kind: "folder", rootPath: "/base/shop", createdAt: at, updatedAt: at, repos: [] };

describe("projects update", () => {
  test.each([
    { flags: ["--name", "Shop 2"], params: { project_id: "prj_1", name: "Shop 2", expected_updated_at: at } },
    { flags: ["--kind", "coding"], params: { project_id: "prj_1", kind: "coding", expected_updated_at: at } },
    { flags: ["--kind", "auto"], params: { project_id: "prj_1", kind: null, expected_updated_at: at } },
  ])("$flags writes with the updated_at it read", async ({ flags, params }) => {
    const run = await cli(["projects", "update", "shop", ...flags, ...SERVER], { script: { "projects.get": project, "projects.update": project } });
    expect(run.code).toBe(0);
    expect(run.fake.calls.map((c) => c.method)).toEqual(["projects.get", "projects.update"]);
    expect(run.fake.calls[1]!.params).toEqual(params);
  });

  test.each([[[]], [["--kind", "weird"]]])("%p is a usage error and makes no call", async (flags) => {
    const run = await cli(["projects", "update", "shop", ...flags, ...SERVER], { script: { "projects.get": project } });
    expect(run.code).toBe(2);
    expect(run.fake.calls).toEqual([]);
  });
});

describe("a session in a project", () => {
  test("--workspace without --project is a usage error and makes no call", async () => {
    const run = await cli(["sessions", "new", "--workspace", "fix-1", ...SERVER], { script: {} });
    expect(run.code).toBe(2);
    expect(run.fake.calls).toEqual([]);
  });
});
