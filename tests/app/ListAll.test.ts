import { describe, expect, test } from "bun:test";

import { LIST_PAGE_CAP, listAllSessions } from "@agent-harness/app/features/sessions/ListAll";

type Params = { topLevel?: boolean; limit: number; cursor?: string };

function fake(pages: { items: string[]; nextCursor?: string | null }[]) {
  const calls: Params[] = [];
  const client = {
    sessions: {
      list: async (params: Params) => {
        calls.push(params);
        return pages[Math.min(calls.length - 1, pages.length - 1)]!;
      },
    },
  };
  return { client, calls };
}

describe("listAllSessions", () => {
  type Page = { items: string[]; nextCursor?: string | null };
  test.each<[string, Page[], string[], number]>([
    ["one page, no cursor", [{ items: ["a", "b"] }], ["a", "b"], 1],
    ["three pages follow the cursor in order", [{ items: ["a"], nextCursor: "c1" }, { items: ["b"], nextCursor: "c2" }, { items: ["c"], nextCursor: null }], ["a", "b", "c"], 3],
    ["a cursor that never ends stops at the page cap", [{ items: ["x"], nextCursor: "again" }], Array<string>(LIST_PAGE_CAP).fill("x"), LIST_PAGE_CAP],
  ])("%s", async (_name, pages, items, calls) => {
    const { client, calls: seen } = fake(pages);
    expect(await listAllSessions(client, { topLevel: true })).toEqual(items);
    expect(seen).toHaveLength(calls);
    expect(seen.every((call) => call.topLevel === true && call.limit === 200)).toBe(true);
    expect(seen[0]!.cursor).toBeUndefined();
    if (calls > 1) {
      expect(seen[1]!.cursor).toBe(pages[0]!.nextCursor!);
    }
  });
});
