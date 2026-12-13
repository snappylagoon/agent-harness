import { afterEach, describe, expect, test } from "bun:test";

import type { AgentClient } from "@agent-harness/client-sdk";

import { acquireSessionFeed, resetSessionFeeds, sessionFeedCount } from "@agent-harness/app/features/chat/SessionFeeds";

// The shared session feed: one `sessions.watch` per (client, session), fanned out to every holder, closed by the last release.

type Stream = { push: () => void; aborted: boolean };

function fakeClient() {
  const streams: Record<string, Stream[]> = {};
  const watch = (args: { sessionId: string }, options: { signal: AbortSignal }) => {
    const stream: Stream = { push: () => undefined, aborted: false };
    (streams[args.sessionId] ??= []).push(stream);
    let wake: (() => void) | undefined;
    let pending = 0;
    stream.push = () => {
      pending += 1;
      wake?.();
    };
    options.signal.addEventListener("abort", () => {
      stream.aborted = true;
      wake?.();
    });
    return {
      cursor: null as string | null,
      async *[Symbol.asyncIterator]() {
        while (!stream.aborted) {
          if (pending === 0) {
            await new Promise<void>((resolve) => (wake = resolve));
          }
          while (pending > 0 && !stream.aborted) {
            pending -= 1;
            yield {};
          }
        }
      },
    };
  };
  const client = { events: { read: async () => ({ head: 1 }) }, sessions: { watch } } as unknown as AgentClient;
  return { client, streams };
}

const settle = () => new Promise((resolve) => setTimeout(resolve, 5));

afterEach(resetSessionFeeds);

describe("session feeds", () => {
  test("two holders on one session share one watch and both hear a change", async () => {
    const { client, streams } = fakeClient();
    const heard: string[] = [];
    acquireSessionFeed(client, "s1", () => heard.push("a"));
    acquireSessionFeed(client, "s1", () => heard.push("b"));
    await settle();
    expect(streams.s1?.length).toBe(1);
    streams.s1?.[0]?.push();
    await settle();
    expect(heard).toEqual(["a", "b"]);
  });

  test("two sessions stream independently", async () => {
    const { client, streams } = fakeClient();
    const heard: string[] = [];
    acquireSessionFeed(client, "s1", () => heard.push("s1"));
    acquireSessionFeed(client, "s2", () => heard.push("s2"));
    await settle();
    streams.s2?.[0]?.push();
    await settle();
    expect(heard).toEqual(["s2"]);
    expect([sessionFeedCount("s1"), sessionFeedCount("s2")]).toEqual([1, 1]);
  });

  test("releasing one holder keeps the stream; the last release aborts it", async () => {
    const { client, streams } = fakeClient();
    const heard: string[] = [];
    const first = acquireSessionFeed(client, "s1", () => heard.push("a"));
    const second = acquireSessionFeed(client, "s1", () => heard.push("b"));
    await settle();
    first();
    first();
    streams.s1?.[0]?.push();
    await settle();
    expect([heard, streams.s1?.[0]?.aborted, sessionFeedCount("s1")]).toEqual([["b"], false, 1]);
    second();
    await settle();
    expect([streams.s1?.[0]?.aborted, sessionFeedCount("s1")]).toEqual([true, 0]);
  });

  test("a late holder gets later changes on the same stream", async () => {
    const { client, streams } = fakeClient();
    const heard: string[] = [];
    acquireSessionFeed(client, "s1", () => heard.push("early"));
    await settle();
    acquireSessionFeed(client, "s1", () => heard.push("late"));
    streams.s1?.[0]?.push();
    await settle();
    expect([streams.s1?.length, heard]).toEqual([1, ["early", "late"]]);
  });
});
