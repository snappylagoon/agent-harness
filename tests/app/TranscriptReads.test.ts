import { describe, expect, test } from "bun:test";

import { readEveryTurn, readNewestTurns } from "@agent-harness/app/features/sessions/TranscriptReads";

function fake(pages: { items: number[]; nextCursor: string | null }[]) {
  const calls: Record<string, unknown>[] = [];
  const client = { sessions: { transcript: async (params: Record<string, unknown>) => (calls.push(params), pages[calls.length - 1]!) } };
  return { client: client as never, calls };
}

describe("transcript reads", () => {
  test("the newest turns are asked for in descending order", async () => {
    const { client, calls } = fake([{ items: [8, 9], nextCursor: "8" }]);
    await readNewestTurns(client, { sessionId: "s1" });
    expect(calls).toEqual([{ sessionId: "s1", order: "desc" }]);
  });

  test("every turn follows the cursor to the end", async () => {
    const { client, calls } = fake([{ items: [1, 2], nextCursor: "2" }, { items: [3], nextCursor: null }]);
    expect(await readEveryTurn(client, "s1")).toEqual([1, 2, 3] as never);
    expect(calls.map((call) => call["cursor"])).toEqual([undefined, "2"]);
  });
});
