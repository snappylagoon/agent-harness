import { describe, expect, test } from "bun:test";

import { AgentError } from "@agent-harness/client-sdk";
import type { AgentClient } from "@agent-harness/client-sdk";

import { encodeBase64 } from "@agent-harness/app/features/terminal/Base64";
import { startTerminalStream } from "@agent-harness/app/features/terminal/TerminalStream";
import type { TerminalSink } from "@agent-harness/app/features/terminal/TerminalStream";

// The stream of one terminal into a screen: offsets across a re-attach, the ack cadence, a gap, the end.

type Event = Record<string, unknown>;
type Attach = { readonly events: readonly Event[]; readonly then: "end" | "fail" | "wait" };

function harness(attaches: readonly Attach[], resized: { cols: number; rows: number; owner: boolean } = { cols: 0, rows: 0, owner: true }, changes: readonly Event[] = []) {
  const seen = { attach: [] as Record<string, unknown>[], ack: [] as number[], input: [] as string[] };
  let next = 0;
  const client = {
    terminals: {
      attach: (params: Record<string, unknown>, options: { signal: AbortSignal }) => {
        seen.attach.push(params);
        const plan = attaches[Math.min(next, attaches.length - 1)]!;
        next += 1;
        return (async function* () {
          yield* plan.events;
          if (plan.then === "fail") {
            throw new Error("socket closed: lagged");
          }
          if (plan.then === "wait") {
            await new Promise<void>((resolve) => options.signal.addEventListener("abort", () => resolve()));
          }
        })();
      },
      watch: (_params: unknown, options: { signal: AbortSignal }) =>
        (async function* () {
          yield* changes;
          await new Promise<void>((resolve) => options.signal.addEventListener("abort", () => resolve()));
        })(),
      ack: async (params: { chars: number }) => void seen.ack.push(params.chars),
      input: async (params: { dataB64: string }) => void seen.input.push(params.dataB64),
      resize: async () => resized,
    },
  } as unknown as AgentClient;
  const screen = { writes: [] as string[], resets: 0, sizes: [] as string[] };
  const sink: TerminalSink = { write: (bytes, done) => (screen.writes.push(new TextDecoder().decode(bytes)), done()), reset: () => void (screen.resets += 1), resize: (cols, rows) => void screen.sizes.push(`${cols}x${rows}`) };
  const outcome = { exits: [] as (number | null)[], gone: 0 };
  const handlers = { sink, onExit: (code: number | null) => void outcome.exits.push(code), onGone: () => void (outcome.gone += 1) };
  return { client, seen, screen, outcome, handlers };
}

const output = (text: string, offset: number): Event => ({ kind: "output", dataB64: encodeBase64(text), offset });
const settle = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 30));

describe("terminal stream", () => {
  test("the grid follows the pty: after what was written before a resized event, and to the size the host answers when another client owns it", async () => {
    const { client, screen, handlers } = harness([{ events: [output("abcd", 0), { kind: "resized", cols: 141, rows: 31 }, output("ef", 4)], then: "wait" }], { cols: 88, rows: 24, owner: false });
    const stream = startTerminalStream(client, "t1", handlers);
    stream.resize(60, 20, "update");
    await settle();
    stream.stop();
    expect(screen.writes).toEqual(["abcd", "ef"]);
    expect([...screen.sizes].sort()).toEqual(["141x31", "88x24"]);
  });

  test.each([
    ["an updated change of this terminal", { change: "updated", terminal: { id: "t1", cols: 90, rows: 25 } }, ["90x25"]],
    ["an updated change of another terminal", { change: "updated", terminal: { id: "t2", cols: 90, rows: 25 } }, []],
    ["the created snapshot", { change: "created", terminal: { id: "t1", cols: 80, rows: 24 } }, []],
  ])("the size from terminals.watch (the attach's resized event is dropped by the socket as a repeated cursor): %s", async (_name, change, sizes) => {
    const { client, screen, handlers } = harness([{ events: [], then: "wait" }], undefined, [change]);
    const stream = startTerminalStream(client, "t1", handlers);
    await settle();
    stream.stop();
    expect(screen.sizes).toEqual(sizes);
  });

  test("a pane that owns the size does not resize its grid to the answer", async () => {
    const { client, screen, handlers } = harness([{ events: [], then: "wait" }], { cols: 60, rows: 20, owner: true });
    const stream = startTerminalStream(client, "t1", handlers);
    stream.resize(60, 20, "claim");
    await settle();
    stream.stop();
    expect(screen.sizes).toEqual([]);
  });

  test("a dropped attach continues from the offset after the last byte written", async () => {
    const { client, seen, screen, handlers } = harness([{ events: [output("abcd", 0)], then: "fail" }, { events: [output("ef", 4)], then: "wait" }]);
    const stream = startTerminalStream(client, "t1", handlers, { retryFirstMs: 1 });
    await settle();
    stream.stop();
    expect(seen.attach.map((params) => params.after)).toEqual([undefined, "4"]);
    expect(screen.writes).toEqual(["abcd", "ef"]);
    expect(stream.offset()).toBe(6);
  });

  test("it acks about every 5000 characters, not before", async () => {
    const chunk = "x".repeat(3_000);
    const { client, seen, handlers } = harness([{ events: [output(chunk, 0), output(chunk, 3_000), output(chunk, 6_000)], then: "wait" }]);
    const stream = startTerminalStream(client, "t1", handlers);
    await settle();
    stream.stop();
    expect(seen.ack).toEqual([6_000]);
  });

  test("a gap clears the screen, the kept screen after it is written", async () => {
    const { client, screen, handlers } = harness([{ events: [output("old", 0), { kind: "gap", floor: 100, head: 200 }, output("tail", 150)], then: "wait" }]);
    const stream = startTerminalStream(client, "t1", handlers);
    await settle();
    stream.stop();
    expect(screen.resets).toBe(1);
    expect(screen.writes).toEqual(["old", "tail"]);
  });

  test("an exit event ends the stream: the screen stays and there is no re-attach", async () => {
    const { client, seen, screen, outcome, handlers } = harness([{ events: [output("bye", 0), { kind: "exit", exitCode: 3, signal: null }], then: "end" }]);
    startTerminalStream(client, "t1", handlers, { retryFirstMs: 1 });
    await settle();
    expect(outcome.exits).toEqual([3]);
    expect(seen.attach).toHaveLength(1);
    expect(screen.resets).toBe(0);
  });

  test("terminal_not_found means the host forgot the terminal: no retry", async () => {
    const { client, seen, outcome, handlers } = harness([{ events: [], then: "end" }]);
    (client.terminals as unknown as { attach: () => never }).attach = () => {
      seen.attach.push({});
      throw new AgentError({ code: "terminal_not_found", message: "No terminal", status: 404 });
    };
    startTerminalStream(client, "t1", handlers, { retryFirstMs: 1 });
    await settle();
    expect(outcome.gone).toBe(1);
    expect(seen.attach).toHaveLength(1);
  });

  test("typing sends base64 input", async () => {
    const { client, seen, handlers } = harness([{ events: [], then: "wait" }]);
    const stream = startTerminalStream(client, "t1", handlers);
    stream.send("ls\r");
    await settle();
    stream.stop();
    expect(seen.input).toEqual([encodeBase64("ls\r")]);
  });
});
