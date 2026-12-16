import { expect, test } from "bun:test";

import { SPEECH_BYTES_PER_SAMPLE, SPEECH_FRAME_BYTES, SpeechDestination, speechDestination } from "@agent-harness/core/Speech";

test.each([
  [true, true, SpeechDestination.Local],
  [true, false, SpeechDestination.Local],
  [false, true, SpeechDestination.Remote],
  [false, false, SpeechDestination.RemoteNeedsConsent],
])("local %p, consented %p goes %s", (local, consented, expected) => {
  expect(speechDestination({ local, consented })).toBe(expected);
});

test("a 100 ms frame is 1600 samples of 2 bytes", () => {
  expect(SPEECH_FRAME_BYTES).toBe(1600 * SPEECH_BYTES_PER_SAMPLE);
});
