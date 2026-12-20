import { expect, test } from "bun:test";
import { HookSound, NotificationKind } from "@agent-harness/protocol/NotificationKinds";
import { playHookSound } from "@agent-harness/app/features/notifications/HookSounds";

test("a browser context that fails to start reports a preview error", async () => {
  const original = Object.getOwnPropertyDescriptor(globalThis, "AudioContext");
  Object.defineProperty(globalThis, "AudioContext", { configurable: true, value: class {
    readonly state = "suspended";
    async resume() {}
  } });
  try {
    await expect(playHookSound(NotificationKind.QuestionWaiting, HookSound.Chime, true)).rejects.toThrow("did not enable audio playback");
  } finally {
    if (original === undefined) Reflect.deleteProperty(globalThis, "AudioContext");
    else Object.defineProperty(globalThis, "AudioContext", original);
  }
});
