import { expect, test } from "bun:test";

import { SpeechEventKind } from "@agent-harness/core";

import { followSpeech } from "../../apps/agent-harness-api/src/Speech";

// A partial draft from the host reaches a speech.follow subscriber with phrase_seq on the wire (no server, a stub host).

test("a partial event of the host is sent with phrase_seq, and the stream ends after ended", async () => {
  const host = {
    speechFollow: async function* () {
      yield { seq: 1, event: { kind: SpeechEventKind.Partial, run: 3, text: "hello wor", phraseSeq: 2 } };
      yield { seq: 2, event: { kind: SpeechEventKind.Ended, run: 3 } };
    },
  };
  const context = { host, caller: { caller: {} }, signal: undefined } as never;
  const items: unknown[] = [];
  for await (const item of followSpeech(context, { sessionId: "s1" })) {
    items.push(item);
  }
  expect(items).toEqual([
    { cursor: "1", event: { kind: "partial", run: 3, text: "hello wor", phrase_seq: 2 } },
    { cursor: "2", event: { kind: "ended", run: 3 }, end: true },
  ]);
});
