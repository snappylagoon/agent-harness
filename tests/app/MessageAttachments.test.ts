import { describe, expect, test } from "bun:test";
import { FeedKind } from "@agent-harness/app/feed/Kinds";
import { emptyLiveTurn, reduceFeed } from "@agent-harness/app/feed/Reducer";
import { viewOfLive, viewOfTranscript } from "@agent-harness/app/feed/TurnView";
import type { TranscriptTurn } from "@agent-harness/app/feed/TurnView";
import { attachmentsOf } from "@agent-harness/app/features/attachments/MessageAttachments";

const file = (id: string) => ({ kind: "file", name: `${id}.png`, mediaType: "image/png", source: { kind: "stored_file", fileId: id } });
describe("message attachment ownership", () => {
  test.each(["", "look at these"])("live/history/replay retain ordered message references with text %j", (text) => {
    const messages = [
      { role: "user", content: [{ kind: "text", text: '<note name="folders">hidden</note>' }, { kind: "text", text }, file("second"), file("first")] },
      { role: "user", content: [file("later")] },
    ];
    const events = messages.map((message, at) => ({ e: { kind: FeedKind.messageAppended, seq: at + 1, message } }));
    const live = events.reduce(reduceFeed, emptyLiveTurn(text, "turn"));
    const history = viewOfTranscript({ turn: { id: "turn", state: "final_answer", inputTokens: 0, outputTokens: 0, costUsd: null }, messages: messages.map((message, at) => ({ id: `m${at}`, sequence: at, message })), toolCalls: [], separators: [] } as unknown as TranscriptTurn);
    const rows = viewOfLive(live, "turn").userMessages;
    expect(rows.map((row) => ({ text: row.text, attachments: row.attachments }))).toEqual(history.userMessages.map((row) => ({ text: row.text, attachments: row.attachments })));
    expect(rows.map((row) => row.attachments.map((one) => one.fileId))).toEqual([["second", "first"], ["later"]]);
    expect(rows[0]!.text).toBe(text);
    expect(events.reduce(reduceFeed, live)).toEqual(live);
    expect(history.userMessageId).toBe("m0");
  });

  test("only stored file parts are references, preserving repeated occurrences", () => {
    expect(attachmentsOf({ content: [file("one"), { kind: "file", source: { kind: "url", url: "https://example.test/image" } }, file("one"), { kind: "file", source: { kind: "stored_file", fileId: "" } }] }).map((one) => one.fileId)).toEqual(["one", "one"]);
  });

  test.each(['', 'assistant reply'])("assistant files survive live/history/replay with text %j", (text) => {
    const message = { role: 'assistant', content: [{ kind: 'text', text }, file('first'), file('second')] };
    const event = { e: { kind: FeedKind.messageAppended, seq: 1, message } };
    const live = reduceFeed(emptyLiveTurn(), event);
    const history = viewOfTranscript({ turn: { id: 'turn', state: 'final_answer' }, messages: [{ id: 'message', sequence: 0, message }], toolCalls: [], separators: [] } as unknown as TranscriptTurn);
    expect(viewOfLive(live, 'turn').attachments).toEqual(history.attachments);
    expect(history.attachments.map(one => one.fileId)).toEqual(['first', 'second']);
    expect(reduceFeed(live, event)).toBe(live);
    expect(viewOfLive(emptyLiveTurn(), 'turn').attachments).toEqual([]);
  });
});
