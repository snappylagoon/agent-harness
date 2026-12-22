import { describe, expect, test } from "bun:test";

import { TRANSCRIPT_STEP, TRANSCRIPT_WINDOW, readOlder, readTranscript, withOlder } from "@agent-harness/app/features/chat/Transcript";
import type { Transcript } from "@agent-harness/app/features/chat/Transcript";

const timeline = { id: "tl" };
const turn = (depth: number, state = "final_answer") => ({ turn: { id: `t${depth}`, depth, state }, messages: [], toolCalls: [], separators: [] });
const ALL = Array.from({ length: 120 }, (_, at) => turn(at + 1));

type Ask = { order?: string; cursor?: string; limit?: number };

/** A host with ALL turns, answering the way sessions.transcript does, and a log of what was asked. */
function host(turns = ALL) {
  const asked: Ask[] = [];
  const client = {
    sessions: {
      transcript: async (ask: Ask & { sessionId: string }) => {
        asked.push({ order: ask.order, cursor: ask.cursor, limit: ask.limit });
        const limit = ask.limit ?? 20;
        if (ask.order === "desc") {
          const below = turns.filter((one) => ask.cursor === undefined || one.turn.depth < Number(ask.cursor));
          const page = below.slice(Math.max(0, below.length - limit));
          return { timeline, items: page, nextCursor: below.length > page.length ? String(page[0]!.turn.depth) : null };
        }
        const ahead = turns.filter((one) => one.turn.depth > Number(ask.cursor ?? 0));
        const page = ahead.slice(0, limit);
        return { timeline, items: page, nextCursor: ahead.length > page.length ? String(page[page.length - 1]!.turn.depth) : null };
      },
    },
  };
  return { client: client as never, asked };
}

const depths = (read: Transcript): number[] => read.items.map((item) => item.turn.depth);

describe("the thread is read newest first", () => {
  test("opening reads one page, the newest turns, and says older ones are left", async () => {
    const { client, asked } = host();
    const read = await readTranscript(client, "s", null, undefined);
    expect(asked).toEqual([{ order: "desc", cursor: undefined, limit: TRANSCRIPT_WINDOW }]);
    expect(depths(read)).toEqual(ALL.slice(-TRANSCRIPT_WINDOW).map((one) => one.turn.depth));
    expect(read.nextCursor).toBe(String(120 - TRANSCRIPT_WINDOW + 1));
  });

  test("a short thread opens whole and has nothing older", async () => {
    const { client } = host(ALL.slice(0, 5));
    const read = await readTranscript(client, "s", null, undefined);
    expect(depths(read)).toEqual([1, 2, 3, 4, 5]);
    expect(read.nextCursor).toBeNull();
  });

  test("older pages walk back to the first turn, with no gap and no repeat", async () => {
    const { client, asked } = host();
    let read = await readTranscript(client, "s", null, undefined);
    while (read.nextCursor !== null) read = await readOlder(client, "s", null, read);
    expect(depths(read)).toEqual(ALL.map((one) => one.turn.depth));
    expect(asked.slice(1).every((ask) => ask.order === "desc" && ask.limit === TRANSCRIPT_STEP)).toBe(true);
  });

  test("an older page that arrives twice adds its turns once", async () => {
    const { client } = host();
    const read = await readTranscript(client, "s", null, undefined);
    const older = await readOlder(client, "s", null, read);
    const again = withOlder(older, older);
    expect(depths(again)).toEqual(depths(older));
    expect(again.nextCursor).toBe(older.nextCursor);
  });
});

describe("a refresh keeps what is loaded and reads forward", () => {
  test("it asks only after the last settled turn and keeps the older cursor", async () => {
    const { client, asked } = host();
    const first = await readTranscript(client, "s", null, undefined);
    const grown = [...ALL, turn(121)];
    const next = host(grown);
    const read = await readTranscript(next.client, "s", null, first);
    expect(next.asked.every((ask) => ask.order === undefined)).toBe(true);
    expect(next.asked[0]!.cursor).toBe("119");
    expect(depths(read)).toEqual([...depths(first), 121]);
    expect(read.nextCursor).toBe(first.nextCursor);
    expect(asked).toHaveLength(1);
  });

  test("a loaded window with one settled turn reads from just before it", async () => {
    const turns = [turn(1), turn(2, "running")];
    const { client, asked } = host(turns);
    const first = await readTranscript(client, "s", null, undefined);
    const again = await readTranscript(client, "s", null, { ...first, items: [turns[0]!, turns[1]!] } as never);
    expect(asked.at(-1)).toEqual({ order: undefined, cursor: "0", limit: 200 });
    expect(depths(again)).toEqual([1, 2]);
  });

  test("a thread with no settled turn is read again from the newest page", async () => {
    const turns = [turn(1, "running")];
    const { client, asked } = host(turns);
    const first = await readTranscript(client, "s", null, undefined);
    await readTranscript(client, "s", null, first);
    expect(asked.map((ask) => ask.order)).toEqual(["desc", "desc"]);
  });
});
