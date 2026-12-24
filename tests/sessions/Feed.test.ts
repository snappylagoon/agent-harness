import { describe, expect, spyOn, test } from "bun:test";

import { WITHHELD, pause, screenedLine } from "@agent-harness/sessions/services/SessionFeed";
import { AiAgentEventKind } from "@agent-harness/agent/events/Kinds";
import { AiBudgetDimension } from "@agent-harness/agent/records/Context";
import { AiTurnOutcome } from "@agent-harness/agent/records/Outcome";
import { CounterName, readCounters } from "@agent-harness/core/Counters";
import type { TraceEvent } from "@agent-harness/sessions/Events";
import { END, type FeedLine, MemoryTurnFeed, feedLineOf, marker, seqOf } from "@agent-harness/sessions/Feed";
import { SessionTurnState } from "@agent-harness/sessions/records/Turn";
import { TURN_STATES } from "@agent-harness/protocol/wire/Views";

test("pause removes its abort listener when the wait ends", async () => {
  const controller = new AbortController();
  const added = spyOn(controller.signal, "addEventListener");
  const removed = spyOn(controller.signal, "removeEventListener");
  await pause(0.001, controller.signal);
  expect(added).toHaveBeenCalledTimes(1);
  expect(removed).toHaveBeenCalledTimes(1);
});

test("pause ends at once on abort", async () => {
  const controller = new AbortController();
  const waiting = pause(60, controller.signal);
  controller.abort();
  await waiting;
});

const hide = (text: string): string => text.replaceAll("alice@example.com", "[hidden]");
const toolResult = (output: string) => ({ v: 1, c: "commit", e: { kind: "tool.result", seq: 3, call: { name: "t", result: { output }, error: null } } });

describe("a tool result in the feed", () => {
  test("is shown through the screen", () => {
    expect(screenedLine(toolResult("mail alice@example.com"), hide).e["call"]).toMatchObject({ result: { output: "mail [hidden]" } });
  });

  test("is withheld when the screen throws", () => {
    const broken = (): string => {
      throw new Error("down");
    };
    expect(screenedLine(toolResult("secret"), broken).e["call"]).toMatchObject({ result: { output: WITHHELD } });
  });

  test("is shown as stored with no screen, and other lines never change", () => {
    const line = toolResult("mail alice@example.com");
    expect(screenedLine(line, null)).toBe(line);
    const other = { v: 1, c: "commit", e: { kind: "model.response", text: "alice@example.com" } };
    expect(screenedLine(other, hide)).toBe(other);
  });
});

describe("feedLineOf: turn.ended speaks the turn states", () => {
  const ended = (state: unknown, exhaustedBy: unknown = null): FeedLine => ({ v: 1, c: "observe", e: { kind: AiAgentEventKind.TurnEnded, seq: 4, state, exhaustedBy } });
  const rows: [string, unknown, unknown, string][] = [
    ["completed", AiTurnOutcome.Completed, null, SessionTurnState.FinalAnswer],
    ["exhausted", AiTurnOutcome.Exhausted, AiBudgetDimension.Steps, SessionTurnState.Exhausted],
    ["failed", AiTurnOutcome.Failed, null, SessionTurnState.Failed],
    ["canceled", AiTurnOutcome.Canceled, null, SessionTurnState.Canceled],
    ["suspended", AiTurnOutcome.Suspended, null, SessionTurnState.AwaitingInput],
    ["time limit", AiTurnOutcome.Exhausted, AiBudgetDimension.Seconds, SessionTurnState.TimedOut],
  ];
  test.each(rows)("%s", (_name, outcome, by, expected) => {
    expect(feedLineOf(ended(outcome, by)).e["state"]).toBe(expected);
  });

  test("every outcome gives a word of TURN_STATES", () => {
    for (const outcome of Object.values(AiTurnOutcome)) {
      expect(TURN_STATES as readonly string[]).toContain(feedLineOf(ended(outcome)).e["state"] as string);
    }
  });

  test("an unknown word, a turn state and another line stay as they are", () => {
    const unknown = ended("odd");
    const known = ended(SessionTurnState.FinalAnswer);
    const other: FeedLine = { v: 1, c: "commit", e: { kind: "tool.result", state: "completed" } };
    expect(feedLineOf(unknown)).toBe(unknown);
    expect(feedLineOf(known)).toBe(known);
    expect(feedLineOf(other)).toBe(other);
  });

  test("the stored line is not changed", () => {
    const line = ended(AiTurnOutcome.Completed);
    feedLineOf(line);
    expect(line.e["state"]).toBe(AiTurnOutcome.Completed);
  });

  test("a marker keeps the seq of the last event", () => {
    expect(marker(END, { state: "final_answer", seq: 4 }).e["seq"]).toBe(seqOf(ended("x")));
  });
});

describe("the memory feed stays bounded", () => {
  const options = { maxEvents: 20, keepFinished: 4, maxChannels: 8, maxTotalLines: 100 };
  const event = (seq: number) => ({ kind: AiAgentEventKind.ToolResult, seq }) as unknown as TraceEvent;
  const load = async (feed: MemoryTurnFeed, turns: number, finish: boolean): Promise<void> => {
    for (let turn = 0; turn < turns; turn += 1) {
      const publish = feed.publisher(`t${turn}`);
      for (let seq = 1; seq <= 30; seq += 1) await publish(event(seq));
      if (finish) feed.end(`t${turn}`, "final_answer");
    }
  };
  const counters = () => {
    const read = readCounters();
    return [read[CounterName.FeedChannels] ?? 0, read[CounterName.FeedBufferedLines] ?? 0];
  };

  test.each([1, 2, 4])("%ix load leaves the counters flat under the caps", async (times) => {
    const feed = new MemoryTurnFeed(options);
    try {
      await load(feed, 50 * times, true);
      const [channels, lines] = counters();
      expect(channels).toBeLessThanOrEqual(options.keepFinished);
      expect(lines).toBeLessThanOrEqual(options.keepFinished * options.maxEvents);
    } finally {
      feed.dispose();
    }
  });

  test("channels that never end are evicted over the cap", async () => {
    const feed = new MemoryTurnFeed(options);
    try {
      await load(feed, 100, false);
      const [channels, lines] = counters();
      expect(channels).toBeLessThanOrEqual(options.maxChannels);
      expect(lines).toBeLessThanOrEqual(options.maxTotalLines);
      expect(feed.attach("t0")).toBeNull();
      expect(feed.attach("t99")).not.toBeNull();
    } finally {
      feed.dispose();
    }
  });

  test("a channel past maxEvents is trimmed and says so", async () => {
    const feed = new MemoryTurnFeed(options);
    try {
      await load(feed, 1, false);
      const attached = feed.attach("t0");
      expect(attached?.trimmed).toBe(true);
      expect(attached?.backlog.map(seqOf)).toEqual(Array.from({ length: 20 }, (_, index) => index + 11));
    } finally {
      feed.dispose();
    }
  });

  test("a published event is kept by reference, not copied", async () => {
    const feed = new MemoryTurnFeed(options);
    try {
      const given = event(1);
      await feed.publisher("t0")(given);
      expect(feed.attach("t0")?.backlog[0]?.e).toBe(given as unknown as Record<string, unknown>);
    } finally {
      feed.dispose();
    }
  });
});

describe("a reader lags past its item cap or byte budget", () => {
  const delta = (seq: number, text: string) => ({ kind: AiAgentEventKind.ModelDelta, seq, messageId: "m", delta: { kind: "text", index: 0, text } }) as unknown as TraceEvent;
  const tool = (seq: number) => ({ kind: AiAgentEventKind.ToolResult, seq }) as unknown as TraceEvent;

  test("two readers of one channel: only the slow one lags", async () => {
    const feed = new MemoryTurnFeed({ readerBytes: 10_000 });
    try {
      const publish = feed.publisher("t");
      await publish(tool(1));
      const slow = feed.attach("t");
      const fast = feed.attach("t");
      const seen: number[] = [];
      const draining = (async () => {
        for await (const line of fast?.live() ?? []) {
          seen.push(seqOf(line));
          if (seen.length === 6) break;
        }
      })();
      for (let seq = 2; seq < 8; seq += 1) {
        await publish(delta(seq, "x".repeat(4_000)));
        await Bun.sleep(1);
      }
      await draining;
      expect(slow?.lagged).toBe(true);
      expect(fast?.lagged).toBe(false);
    } finally {
      feed.dispose();
    }
  });

  test("over the item cap it still lags", async () => {
    const feed = new MemoryTurnFeed({ readerEvents: 3 });
    try {
      const publish = feed.publisher("t");
      await publish(tool(1));
      const reader = feed.attach("t");
      for (let seq = 2; seq < 8; seq += 1) await publish(tool(seq));
      expect(reader?.lagged).toBe(true);
    } finally {
      feed.dispose();
    }
  });
});
