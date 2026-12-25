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

describe("projects workspaces log and prune", () => {
  const ws = (name: string, opts: { dirty?: boolean; unmerged?: boolean; sessions?: string[] } = {}) => ({
    name,
    path: `/base/shop/workspaces/${name}`,
    phase: "ready",
    dirty: opts.dirty ?? false,
    unmerged: opts.unmerged ?? false,
    sessions: opts.sessions ?? [],
    repos: [{ name: "api", kind: "git", path: `/base/shop/workspaces/${name}/api`, worktree: true, branch: name, dirty: opts.dirty ?? false, unmerged: opts.unmerged ?? false }],
  });

  const lineageItems = [
    {
      id: "lin_1",
      projectId: "prj_1",
      parent: { kind: "session", id: "sess_1" },
      child: { kind: "task_folder", id: "prj_1/clean-1" },
      origin: "orchestrator",
      createdBy: "u1",
      createdAt: at,
      checkouts: [{ repo: "api", path: "/base/shop/workspaces/clean-1/api", branch: "clean-1", branchCreated: true }],
    },
    {
      id: "lin_2",
      projectId: "prj_1",
      parent: { kind: "session", id: "sess_1" },
      child: { kind: "task_folder", id: "prj_1/unmerged-1" },
      origin: "orchestrator",
      createdBy: "u1",
      createdAt: at,
      checkouts: [{ repo: "api", path: "/base/shop/workspaces/unmerged-1/api", branch: "unmerged-1", branchCreated: true }],
    },
  ];

  test("projects workspaces log joins lineage, session titles, and live status", async () => {
    const run = await cli(["projects", "workspaces", "log", "shop", ...SERVER], {
      script: {
        "projects.get": project,
        "projects.workspaces.lineage": { items: lineageItems, nextCursor: null },
        "projects.workspaces.list": { items: [ws("clean-1"), ws("unmerged-1", { unmerged: true })], nextCursor: null, external: [], warnings: [] },
        "sessions.list": {
          items: [
            {
              id: "sess_1",
              title: "Auth refactor",
              agentRef: "assistant",
              sessionType: "chat",
              state: "active",
              activeTimelineId: "tl_1",
              ownerId: "u1",
              tenant: "default",
              teamRef: null,
              trigger: "manual",
              source: null,
              parentSessionId: null,
              forkedFromSessionId: null,
              forkedFromTurnId: null,
              labels: {},
              createdAt: at,
              updatedAt: at,
            },
          ],
          nextCursor: null,
        },
      },
    });
    expect(run.err).toBe("");
    expect(run.code).toBe(0);
    expect(run.out).toContain("Auth refactor");
    expect(run.out).toContain("merged_clean");
    expect(run.out).toContain("unmerged");
  });

  test("projects workspaces prune removes only merged clean folders and honours --dry-run", async () => {
    const baseScript = {
      "projects.get": project,
      "projects.workspaces.lineage": { items: lineageItems, nextCursor: null },
      "projects.workspaces.list": {
        items: [ws("clean-1"), ws("unmerged-1", { unmerged: true }), ws("dirty-1", { dirty: true })],
        nextCursor: null,
        external: [],
        warnings: [],
      },
      "projects.workspaces.remove": { repos: [{ repo: "api", branch: { name: "clean-1", deleted: true } }] },
    };

    const dry = await cli(["projects", "workspaces", "prune", "shop", "--dry-run", ...SERVER], { script: baseScript });
    expect(dry.code).toBe(0);
    expect(dry.out).toContain("would remove (1): clean-1");
    expect(dry.out).toContain("kept unmerged-1: unmerged");
    expect(dry.out).toContain("kept dirty-1: dirty");
    expect(dry.fake.calls.some((c) => c.method === "projects.workspaces.remove")).toBe(false);

    const live = await cli(["projects", "workspaces", "prune", "shop", ...SERVER], { script: baseScript });
    expect(live.code).toBe(0);
    expect(live.out).toContain("removed (1): clean-1");
    expect(live.fake.calls.filter((c) => c.method === "projects.workspaces.remove").map((c) => c.params)).toEqual([
      { project_id: "prj_1", name: "clean-1" },
    ]);
  });
});
