import { afterEach, describe, expect, spyOn, test } from "bun:test";

import { CounterName, readCounters } from "@agent-harness/core/Counters";
import { AiAgentEventKind } from "@agent-harness/agent/events/Kinds";
import type { TraceEvent } from "@agent-harness/sessions/Events";
import { DROPPED, type ITraceStore, TraceWriter } from "@agent-harness/sessions/Trace";

class MemoryStore implements ITraceStore {
  readonly files = new Map<string, Uint8Array>();
  async put(key: string, data: Uint8Array): Promise<void> {
    this.files.set(key, data);
  }
  async get(key: string): Promise<Uint8Array> {
    return this.files.get(key) as Uint8Array;
  }
  async list(prefix: string): Promise<string[]> {
    return [...this.files.keys()].filter((key) => key.startsWith(prefix)).sort();
  }
  async deletePrefix(): Promise<number> {
    return 0;
  }
  async append(): Promise<void> {}
  async size(): Promise<number | null> {
    return null;
  }
  text(): string {
    return [...this.files.values()].map((data) => new TextDecoder().decode(data)).join("");
  }
}

const event = (seq: number) => ({ kind: AiAgentEventKind.ToolResult, seq }) as unknown as TraceEvent;
const open = (): number => readCounters()[CounterName.TraceOpenWriters] ?? 0;
const timers = (writer: TraceWriter): { ticker: unknown; idle: unknown } => writer as unknown as { ticker: unknown; idle: unknown };
const writers: TraceWriter[] = [];
const make = (store: ITraceStore, options: ConstructorParameters<typeof TraceWriter>[2] = {}): TraceWriter => {
  const writer = new TraceWriter(store, "p/", options);
  writers.push(writer);
  return writer;
};

afterEach(async () => {
  for (const writer of writers.splice(0)) await writer.close();
});

describe("the trace writer", () => {
  test("drops lines without parsing them and the marker carries the seq and count", async () => {
    const store = new MemoryStore();
    const writer = make(store, { maxBufferBytes: 200 });
    const parse = spyOn(JSON, "parse");
    for (let seq = 1; seq <= 10_000; seq += 1) writer.write(event(seq));
    const parses = parse.mock.calls.length;
    parse.mockRestore();
    expect(parses).toBe(0);
    await writer.close();
    const marker = store
      .text()
      .split("\n")
      .filter((line) => line.includes(DROPPED))
      .map((line) => JSON.parse(line).e as { seq: number; count: number })[0];
    expect(marker?.count).toBeGreaterThan(9_000);
    expect(marker?.seq).toBe(marker!.count);
  });

  test("the timer stops once the buffer drains", async () => {
    const writer = make(new MemoryStore(), { flushSeconds: 0.01 });
    writer.write(event(1));
    expect(timers(writer).ticker).not.toBeNull();
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(timers(writer).ticker).toBeNull();
  });

  test("close clears the timers", async () => {
    const writer = make(new MemoryStore());
    writer.write(event(1));
    await writer.close();
    expect(timers(writer).ticker).toBeNull();
    expect(timers(writer).idle).toBeNull();
  });

  test("an abandoned writer leaves the open set and a later write returns it", async () => {
    const start = open();
    const writer = make(new MemoryStore(), { flushSeconds: 0.01, idleSeconds: 0.05 });
    expect(open()).toBe(start + 1);
    writer.write(event(1));
    await new Promise((resolve) => setTimeout(resolve, 250));
    expect(open()).toBe(start);
    writer.write(event(2));
    expect(open()).toBe(start + 1);
    await writer.close();
    expect(open()).toBe(start);
  });
});
