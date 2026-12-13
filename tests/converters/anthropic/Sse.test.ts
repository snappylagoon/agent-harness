import { describe, expect, test } from "bun:test";

import { createSseDecoder } from "@agent-harness/core/converters/Sse";

const feed = (parts: readonly (string | Uint8Array)[]) => {
  const decoder = createSseDecoder();
  return [...parts.flatMap((part) => decoder.push(part)), ...decoder.end()];
};

describe("the SSE decoder", () => {
  test.each([
    ["one event", ['event: a\ndata: {"x":1}\n\n'], [{ event: "a", data: '{"x":1}' }]],
    ["a split inside a field name", ["eve", "nt: a\nda", "ta: 1\n\n"], [{ event: "a", data: "1" }]],
    ["CRLF split between the two characters", ["data: 1\r", "\n\r", "\ndata: 2\n\n"], [{ event: undefined, data: "1" }, { event: undefined, data: "2" }]],
    ["comments and unknown fields are skipped", [": ping\nid: 7\ndata: 1\n\n"], [{ event: undefined, data: "1" }]],
    ["several data lines join with a newline", ["data: a\ndata: b\n\n"], [{ event: undefined, data: "a\nb" }]],
    ["an event with no blank line is delivered at the end", ["data: tail"], [{ event: undefined, data: "tail" }]],
    ["a bare blank line is no event", ["\n\n\n"], []],
  ])("%s", (_name, parts, events) => {
    expect(feed(parts)).toEqual(events);
  });

  test("a multi-byte character cut between two chunks survives", () => {
    const bytes = new TextEncoder().encode("data: café\n\n");
    expect(feed([bytes.slice(0, 10), bytes.slice(10)])).toEqual([{ event: undefined, data: "café" }]);
  });
});
