import { describe, expect, test } from "bun:test";

import { McpRuntime } from "@agent-harness/agent/tools/Mcp";
import type { IAiMcpSession, IAiMcpTransport } from "@agent-harness/agent/tools/Transports";

/** A transport whose opens are gated by the test: `release()` lets the oldest unsettled open come up, `fail()` fails it. */
class GatedTransport implements IAiMcpTransport {
  readonly gates: { resolve: (session: IAiMcpSession) => void; reject: (error: Error) => void }[] = [];
  readonly sessions: { closed: number }[] = [];
  private next = 0;

  open(): Promise<IAiMcpSession> {
    return new Promise((resolve, reject) => {
      this.gates.push({ resolve, reject });
    });
  }

  release(): void {
    const record = { closed: 0 };
    this.sessions[this.next] = record;
    this.gates[this.next]?.resolve({
      client: {} as IAiMcpSession["client"],
      close: async () => {
        record.closed += 1;
      },
    });
    this.next += 1;
  }

  fail(): void {
    this.gates[this.next]?.reject(new Error("refused"));
    this.next += 1;
  }
}

const tick = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0));
const quiet = (promise: Promise<unknown>): Promise<unknown> =>
  promise.then(
    () => undefined,
    () => undefined,
  );

type Step = "open" | "close" | "release" | "fail";
type Sequence = {
  readonly name: string;
  readonly steps: readonly Step[];
  /** How many connections the transport was asked for. */
  readonly opens: number;
  /** The close count of the last session that came up (`null`: none came up). */
  readonly lastClosed: number | null;
};

const SEQUENCES: readonly Sequence[] = [
  { name: "close during an in-flight open waits for it, then closes the session", steps: ["open", "close", "release"], opens: 1, lastClosed: 1 },
  { name: "a failed open, then a close, leaves nothing", steps: ["open", "fail", "close"], opens: 1, lastClosed: null },
  { name: "a close during an open that then fails closes nothing", steps: ["open", "close", "fail"], opens: 1, lastClosed: null },
  { name: "two opens share one connection; one close leaves it open", steps: ["open", "open", "release", "close"], opens: 1, lastClosed: 0 },
  { name: "two opens, two closes: closed exactly once", steps: ["open", "open", "release", "close", "close"], opens: 1, lastClosed: 1 },
  {
    name: "extra closes never go negative: the next open keeps its session until its own close",
    steps: ["open", "release", "close", "close", "close", "open", "release", "open", "close"],
    opens: 2,
    lastClosed: 0,
  },
  {
    name: "a close that raced a failing open does not leave the next open one short",
    steps: ["open", "close", "fail", "open", "release", "open", "close"],
    opens: 2,
    lastClosed: 0,
  },
];

describe("McpRuntime lifetime: event sequences", () => {
  for (const sequence of SEQUENCES) {
    test(sequence.name, async () => {
      const transport = new GatedTransport();
      const runtime = new McpRuntime("t", transport);
      const pending: Promise<unknown>[] = [];
      for (const step of sequence.steps) {
        if (step === "open") pending.push(quiet(runtime.open()));
        else if (step === "close") pending.push(quiet(runtime.aclose()));
        else if (step === "release") transport.release();
        else transport.fail();
        await tick();
      }
      await Promise.race([
        Promise.all(pending),
        new Promise((_, reject) => setTimeout(() => reject(new Error("STALE: lifetime")), 2000)),
      ]);
      expect(transport.gates).toHaveLength(sequence.opens);
      const closed = transport.sessions.map((s) => s.closed);
      expect(closed.every((n) => n <= 1)).toBe(true);
      if (sequence.lastClosed !== null) {
        expect(closed.at(-1)).toBe(sequence.lastClosed);
      }
    });
  }
});
