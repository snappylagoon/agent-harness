import { describe, expect, test } from "bun:test";

import { SidebarSegment } from "@agent-harness/app/features/sidebar/CurrentProject";
import { scopeFor } from "@agent-harness/app/features/sidebar/ScopeFollow";
import { ROOT_DEPTH_CAP, rootOf } from "@agent-harness/app/features/sessions/RootSession";

const base = { openProjectId: null, segment: SidebarSegment.Chats, selectedProjectId: null, chosenThisVisit: false, rootKnown: true };

describe("scopeFor: the sidebar scope follows the open session", () => {
  test.each([
    ["unbound root in Chats: in scope", {}, null],
    ["bound root in Projects with its project: in scope", { openProjectId: "p1", segment: SidebarSegment.Projects, selectedProjectId: "p1" }, null],
    ["bound root in Chats: Projects with its project", { openProjectId: "p1" }, { segment: SidebarSegment.Projects, projectId: "p1" }],
    ["bound root in Projects with another project selected", { openProjectId: "p1", segment: SidebarSegment.Projects, selectedProjectId: "p2" }, { segment: SidebarSegment.Projects, projectId: "p1" }],
    ["unbound root in Projects: Chats", { segment: SidebarSegment.Projects, selectedProjectId: "p2" }, { segment: SidebarSegment.Chats, projectId: "p2" }],
    ["a segment chosen this visit wins", { openProjectId: "p1", chosenThisVisit: true }, null],
    ["no root yet: no change", { openProjectId: "p1", rootKnown: false }, null],
  ])("%s", (_name, input, expected) => {
    expect(scopeFor({ ...base, ...input })).toEqual(expected);
  });
});

/** A fake client over `parents` (id to parent id); an id that is not a key cannot be read. */
const fake = (parents: Record<string, string | null>) => ({
  sessions: {
    get: async ({ sessionId }: { sessionId: string }) => {
      if (!(sessionId in parents)) {
        throw new Error("session_not_found");
      }
      return { session: { parentSessionId: parents[sessionId] } };
    },
    project: { get: async () => ({ project: null }) },
  },
});

describe("rootOf", () => {
  test.each([
    ["a root is its own root", { a: null }, "a", "a", ["a"]],
    ["a child", { a: null, b: "a" }, "b", "a", ["b", "a"]],
    ["a grandchild", { a: null, b: "a", c: "b" }, "c", "a", ["c", "b", "a"]],
    ["a missing parent stops at the last found session", { b: "gone" }, "b", "b", ["b"]],
    ["a cycle stops", { a: "b", b: "a" }, "a", "b", ["a", "b"]],
  ])("%s", async (_name, parents, from, rootId, chain) => {
    expect(await rootOf(fake(parents), from)).toEqual({ rootId, chain });
  });

  test("a chain deeper than the cap stops at the cap", async () => {
    const parents: Record<string, string | null> = {};
    for (let i = 0; i < 20; i++) {
      parents[`s${i}`] = i === 19 ? null : `s${i + 1}`;
    }
    expect((await rootOf(fake(parents), "s0")).chain).toHaveLength(ROOT_DEPTH_CAP);
  });
});
