import { describe, expect, test } from "bun:test";

import { PagerEvent, PagerKind, reducePager } from "@agent-harness/app/features/chat/OlderMessages";
import { keptTurn, withMessagePage } from "@agent-harness/app/features/chat/Transcript";
import { sectionEndOf, workOf } from "@agent-harness/app/feed/TurnWork";
import type { TurnView } from "@agent-harness/app/feed/TurnView";

const message = (sequence: number) => ({ id: `m${sequence}`, turnId: "t", sequence });
const call = (callId: string) => ({ turnId: "t", callId });
const item = (sequences: number[], older: number | null, calls: string[] = []) =>
  ({ turn: { id: "t" }, messages: sequences.map(message), toolCalls: calls.map(call), separators: [], olderBeforeSequence: older }) as never;
const read = (one: unknown) => {
  const held = one as { messages: { sequence: number }[]; toolCalls: { callId: string }[]; olderBeforeSequence: number | null };
  return { at: held.messages.map((m) => m.sequence), calls: held.toolCalls.map((c) => c.callId), older: held.olderBeforeSequence };
};

describe("parts of one turn", () => {
  test("an older page merges by id and call, in sequence order, across gaps and a repeated opening message", () => {
    const merged = withMessagePage(item([0, 7, 9], 7, ["b"]), { messages: [0, 2, 4].map(message), toolCalls: [call("a"), call("b")], separators: [], olderBeforeSequence: null } as never);
    expect(read(merged)).toEqual({ at: [0, 2, 4, 7, 9], calls: ["a", "b"], older: null });
  });

  test.each([
    { name: "keeps the older messages loaded", held: item([0, 3, 5, 7], 3), next: item([0, 7, 9], 7), at: [0, 3, 5, 7, 9], older: 3 },
    { name: "leaves the older cursor open over a hole", held: item([0, 3, 5], 3), next: item([0, 20, 22], 20), at: [0, 3, 5, 20, 22], older: 20 },
    { name: "takes a whole read as it is", held: item([0, 3], 3), next: item([0, 1, 3], null), at: [0, 1, 3], older: null },
  ])("a turn read again $name", ({ held, next, at, older }) => {
    expect(read(keptTurn(held, next))).toMatchObject({ at, older });
  });
});

describe("a work section is named by what ends it", () => {
  const text = { kind: "text", text: "x" };
  const steer = { kind: "user", message: { messageId: "u1", text: "go" } };
  const viewOf = (parts: readonly unknown[]) => ({ parts, tools: {}, live: false, reasoning: "" }) as unknown as TurnView;
  const names = (parts: readonly unknown[], after: number) => sectionEndOf(viewOf(parts), workOf(viewOf(parts)), after);

  test.each([
    { name: "the next steer", before: [text, steer, text], after: 1, prepended: [text, steer, text], at: 1, is: "user:u1" },
    { name: "the turn's end", before: [steer, text, text], after: 3, prepended: [steer, text, text], at: 5, is: "end" },
  ])("$name, whatever is prepended", ({ before, after, prepended, at, is }) => {
    const grown = [...prepended.slice(0, 2), ...before];
    expect(names(before, after)).toBe(is);
    expect(names(grown, at + (is === "end" ? 0 : 2))).toBe(is);
  });
});

test.each([
  [PagerKind.Idle, PagerEvent.Requested, PagerKind.Loading],
  [PagerKind.Failed, PagerEvent.Requested, PagerKind.Loading],
  [PagerKind.Loading, PagerEvent.Loaded, PagerKind.Idle],
  [PagerKind.Loading, PagerEvent.Failed, PagerKind.Failed],
  [PagerKind.Idle, PagerEvent.Failed, PagerKind.Idle],
])("older messages: %s on %s is %s", (state, event, next) => {
  expect(reducePager(state, event)).toBe(next);
});
