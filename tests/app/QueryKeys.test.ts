import { describe, expect, test } from "bun:test";
import { createQueryClient, keys } from "@agent-harness/app/client/Query";



describe("the file viewer's query keys", () => {
  test("a view key sits under its project's prefix and apart from the tree", () => {
    const queries = createQueryClient();
    queries.setQueryData(keys.files.view("p1", "/a/b.ts"), { content: "x" });
    queries.setQueryData(keys.files.view("p2", "/a/b.ts"), { content: "y" });
    queries.setQueryData(keys.files.folder("p1", "/a"), { entries: [] });
    void queries.invalidateQueries({ queryKey: keys.files.viewOf("p1"), refetchType: "none" });
    const stale = (key: readonly unknown[]) => queries.getQueryState(key)?.isInvalidated;
    expect([stale(keys.files.view("p1", "/a/b.ts")), stale(keys.files.view("p2", "/a/b.ts")), stale(keys.files.folder("p1", "/a"))]).toEqual([true, false, false]);
  });
});
