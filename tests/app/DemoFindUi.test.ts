import { describe, expect, test } from "bun:test";

import { createDemoBackend } from "@agent-harness/app/demo/Backend";

// The demo `files.find`: the same ranking, kind filter, limit and `truncated` as the host, over the invented demo tree.

const setup = async () => {
  const demo = createDemoBackend({ validate: true });
  const project = await demo.client.projects.create({ name: "Shop", repos: [String.raw`C:\Work\shop`] });
  return { client: demo.client, projectId: project.id };
};

describe("demo files.find", () => {
  test("a name prefix ranks before a name that only contains the query, before a path that contains it", async () => {
    const { client, projectId } = await setup();
    const { items } = await client.files.find({ projectId, query: "app", limit: 100 });
    const names = items.map((item) => item.name);
    expect(names.slice(0, 1)).toEqual(["App.tsx"]);
    const lib = await client.files.find({ projectId, query: "lib" });
    expect(lib.items[0]!.name).toBe("lib");
    expect(lib.items.some((item) => item.name === "format.ts")).toBe(true);
    expect(lib.items.findIndex((item) => item.name === "format.ts")).toBeGreaterThan(0);
  });

  test.each([
    ["file", ["file"]],
    ["folder", ["folder"]],
  ] as const)("kind %s lists only that kind", async (kind, expected) => {
    const { client, projectId } = await setup();
    const { items } = await client.files.find({ projectId, query: "s", kind });
    expect(items.length).toBeGreaterThan(0);
    expect([...new Set(items.map((item) => item.kind))]).toEqual([...expected]);
  });

  test("the limit cuts the answer and says so; the locked folder is never listed", async () => {
    const { client, projectId } = await setup();
    const cut = await client.files.find({ projectId, query: "", limit: 3 });
    expect([cut.items.length, cut.truncated]).toEqual([3, true]);
    const all = await client.files.find({ projectId, query: "", limit: 100 });
    expect(all.items.some((item) => item.name === "locked" || item.name === "secret.txt")).toBe(false);
  });
});
