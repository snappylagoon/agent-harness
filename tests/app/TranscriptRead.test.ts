import { describe, expect, test } from "bun:test";

import { TRANSCRIPT_STEP, TRANSCRIPT_WINDOW, readOlder, readTranscript, withOlder } from "@agent-harness/app/features/chat/Transcript";
import type { Transcript } from "@agent-harness/app/features/chat/Transcript";

const timeline = { id: "tl" };
const turn = (depth: number, state = "final_answer") => ({ turn: { id: `t${depth}`, depth, state }, messages: [], toolCalls: [], separators: [] });
const ALL = Array.from({ length: 120 }, (_, at) => turn(at + 1));

type Ask = { tail?: number; lean?: boolean; order?: string; cursor?: string; limit?: number };

/** A host with ALL turns, answering the way sessions.transcript does, and a log of what was asked. */
function host(turns = ALL) {
  const asked: Ask[] = [];
  const client = {
    sessions: {
      transcript: async (ask: Ask & { sessionId: string }) => {
        asked.push({ tail: ask.tail, lean: ask.lean, order: ask.order, cursor: ask.cursor, limit: ask.limit });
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
    expect(asked).toEqual([{ order: "desc", cursor: undefined, limit: 5, tail: 5, lean: true }]);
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

describe("refreshing a cached chat", () => {
  test.each([1, 7, 100])("%i new turns still need only one bounded request", async added => {
    const first = await readTranscript(host().client, "s", null, undefined);
    const grown = [...ALL, ...Array.from({ length: added }, (_, at) => turn(121 + at))];
    const next = host(grown);
    const read = await readTranscript(next.client, "s", null, first);
    expect(next.asked).toHaveLength(1);
    expect(depths(read)).toEqual(grown.slice(-5).map(one => one.turn.depth));
    expect(read.nextCursor).toBe(String(116 + added));
  });

  test("a large message gap remains pageable without a blocking backfill", async () => {
    const old = await readTranscript(host().client, "s", null, undefined);
    const current = { ...ALL.at(-1)!, olderBeforeSequence: 300, messages: [{ id: "opening", sequence: 0 }, { id: "tail", sequence: 300 }] };
    const next = host([...ALL.slice(0, -1), current as never]);
    const read = await readTranscript(next.client, "s", null, old);
    expect(read.items.at(-1)?.olderBeforeSequence).toBe(300);
  });

  test("a refresh keeps the page explicitly opened on this branch", async () => {
    const { client } = host();
    const first = await readTranscript(client, "s", null, undefined);
    const expanded = await readOlder(client, "s", null, first);
    expect(await readTranscript(client, "s", null, expanded)).toEqual(expanded);
  });
});
