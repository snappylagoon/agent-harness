import { describe, expect, test } from "bun:test";

import { streamWithRetry } from "@agent-harness/core/bindings/Retry";
import { ManualClock } from "@agent-harness/core/Clock";
import { AiCallErrorKind } from "@agent-harness/core/Errors";
import type { AiCallError } from "@agent-harness/core/Errors";
import { aiCallError } from "@agent-harness/core/generation/Result";
import type { AiStreamEvent } from "@agent-harness/core/generation/Streaming";
import { isAiCallError } from "@agent-harness/core/generation/Result";

const failure = (retryable: boolean): AiCallError =>
  aiCallError({ kind: AiCallErrorKind.Transport, code: "stream_error", message: "down", retryable });
const delta = { kind: "text", index: 0, text: "hi" } as AiStreamEvent;

async function run(opens: readonly (readonly AiStreamEvent[])[], attempts: number): Promise<{ events: AiStreamEvent[]; opened: number }> {
  let opened = 0;
  const events: AiStreamEvent[] = [];
  const stream = streamWithRetry(
    async function* () {
      const script = opens[Math.min(opened, opens.length - 1)] ?? [];
      opened += 1;
      yield* script;
    },
    { clock: new ManualClock(), attempts },
  );
  for await (const event of stream) {
    events.push(event);
  }
  return { events, opened };
}

describe("a stream with retries ends with exactly one terminal event, or a clean close", () => {
  const table: readonly { name: string; opens: readonly (readonly AiStreamEvent[])[]; attempts: number; opened: number; last: "error" | "delta" | "nothing" }[] = [
    { name: "a retryable failure before any event is opened again", opens: [[failure(true)], [delta]], attempts: 3, opened: 2, last: "delta" },
    { name: "a failure after an event is the stream's last event, not retried", opens: [[delta, failure(true)]], attempts: 3, opened: 1, last: "error" },
    { name: "a non-retryable failure is the last event", opens: [[failure(false)]], attempts: 3, opened: 1, last: "error" },
    { name: "the last attempt's failure is delivered", opens: [[failure(true)]], attempts: 2, opened: 2, last: "error" },
    { name: "attempts of 0 is an error, never a stream that says nothing", opens: [[delta]], attempts: 0, opened: 0, last: "error" },
  ];
  for (const { name, opens, attempts, opened, last } of table) {
    test(name, async () => {
      const result = await run(opens, attempts);
      expect(result.opened).toBe(opened);
      const tail = result.events[result.events.length - 1];
      const kind = tail === undefined ? "nothing" : isAiCallError(tail) ? "error" : "delta";
      expect(kind).toBe(last);
    });
  }
});
