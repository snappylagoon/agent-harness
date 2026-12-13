import { describe, expect, test } from "bun:test";

import { ROOT_DEPTH_CAP, rootOf } from "@agent-harness/app/features/sessions/RootSession";
const fake = (parents: Record<string, string | null>) => ({ sessions: {
  get: async ({ sessionId }: { sessionId: string }) => {
    if (!(sessionId in parents)) throw new Error("missing fixture session");
    return { session: { parentSessionId: parents[sessionId] } };
  },
  project: { get: async () => ({ project: null }) },
} });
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
