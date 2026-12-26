import { describe, expect, test } from "bun:test";

import { AiAgentEventKind } from "@agent-harness/agent/events/Kinds";
import { END, type FeedLine, marker, seqOf } from "@agent-harness/sessions/Feed";
import { coalesceDeltas } from "@agent-harness/sessions/services/FeedCoalesce";

const delta = (seq: number, text: string, kind = "text", index = 0, messageId = "m1"): FeedLine => ({
  v: 1,
  c: "observe",
  e: { kind: AiAgentEventKind.ModelDelta, seq, messageId, delta: { kind, index, text } },
});
const other = (seq: number): FeedLine => ({ v: 1, c: "commit", e: { kind: AiAgentEventKind.ToolResult, seq } });

async function* of(lines: FeedLine[]): AsyncGenerator<FeedLine> {
  for (const line of lines) yield line;
}
const collect = async (source: AsyncIterable<FeedLine>, ms = 10): Promise<FeedLine[]> => {
  const out: FeedLine[] = [];
  for await (const line of coalesceDeltas(source, { ms })) out.push(line);
  return out;
};
/** The text of each block, in order of first appearance. */
const texts = (lines: FeedLine[]): string[] => {
  const blocks = new Map<string, string>();
  for (const line of lines) {
    const d = line.e["delta"] as { kind: string; index: number; text: string } | undefined;
    if (d === undefined) continue;
    const key = `${String(line.e["messageId"])}/${d.kind}/${d.index}`;
    blocks.set(key, (blocks.get(key) ?? "") + d.text);
  }
  return [...blocks.entries()].map(([key, text]) => `${key}=${text}`);
};

describe("coalesceDeltas keeps order and text", () => {
  const rows: [string, FeedLine[]][] = [
    ["one block", [delta(1, "a"), delta(2, "b"), delta(3, "c")]],
    ["text then reasoning", [delta(1, "a"), delta(2, "x", "reasoning"), delta(3, "b")]],
    ["with other kinds between", [delta(1, "a"), other(2), delta(3, "b"), delta(4, "c"), other(5)]],
    ["two blocks", [delta(1, "a", "text", 0), delta(2, "b", "text", 1), delta(3, "c", "text", 1)]],
    ["two messages", [delta(1, "a", "text", 0, "m1"), delta(2, "b", "text", 0, "m2")]],
  ];
  test.each(rows)("%s", async (_name, lines) => {
    const out = await collect(of(lines));
    expect(texts(out)).toEqual(texts(lines));
    expect(out.map(seqOf)).toEqual([...out.map(seqOf)].sort((a, b) => a - b));
    expect(out.length).toBeLessThanOrEqual(lines.length);
  });
});

test("text deltas of one block merge only within the same phase; a phase change flushes", async () => {
  const phased = (seq: number, text: string, phase?: string): FeedLine => ({
    v: 1,
    c: "observe",
    e: { kind: AiAgentEventKind.ModelDelta, seq, messageId: "m1", delta: { kind: "text", index: 0, text, ...(phase === undefined ? {} : { phase }) } },
  });
  const out = await collect(of([phased(1, "Let me ", "commentary"), phased(2, "check.", "commentary"), phased(3, "Done.", "final_answer"), phased(4, " Really.")]));
  expect(out.map((line) => (line.e["delta"] as { kind: string; index: number; text: string; phase?: string }))).toEqual([
    { kind: "text", index: 0, text: "Let me check.", phase: "commentary" },
    { kind: "text", index: 0, text: "Done.", phase: "final_answer" },
    { kind: "text", index: 0, text: " Really." },
  ]);
});

test("a merged line carries the last seq", async () => {
  const out = await collect(of([delta(4, "a"), delta(5, "b"), delta(6, "c")]));
  expect(out).toHaveLength(1);
  expect(seqOf(out[0] as FeedLine)).toBe(6);
  expect((out[0]?.e["delta"] as { text: string }).text).toBe("abc");
});

test("an idle source flushes a pending delta after the window", async () => {
  let release: () => void = () => undefined;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  async function* idle(): AsyncGenerator<FeedLine> {
    yield delta(1, "a");
    yield delta(2, "b");
    await gate;
  }
  const iterator = coalesceDeltas(idle(), { ms: 10 });
  const started = Date.now();
  const first = await iterator.next();
  expect(Date.now() - started).toBeLessThan(1000);
  expect((first.value as FeedLine).e["delta"]).toMatchObject({ text: "ab" });
  release();
  await iterator.return(undefined);
});

test("a line of another kind flushes the pending delta first", async () => {
  const out = await collect(of([delta(1, "a"), marker(END, { seq: 2 })]));
  expect(out.map((line) => line.e["kind"])).toEqual([AiAgentEventKind.ModelDelta, END]);
});

test("the input lines are not changed", async () => {
  const lines = [delta(1, "a"), delta(2, "b")];
  const before = JSON.stringify(lines);
  await collect(of(lines));
  expect(JSON.stringify(lines)).toBe(before);
});

test("an early exit closes the source", async () => {
  let closed = false;
  async function* source(): AsyncGenerator<FeedLine> {
    try {
      yield other(1);
      yield other(2);
    } finally {
      closed = true;
    }
  }
  const iterator = coalesceDeltas(source(), { ms: 10 });
  await iterator.next();
  await iterator.return(undefined);
  expect(closed).toBe(true);
});
