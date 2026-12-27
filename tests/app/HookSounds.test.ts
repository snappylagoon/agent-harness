import { expect, test } from "bun:test";
import { HookSound, NotificationKind } from "@agent-harness/protocol/NotificationKinds";
import { notificationPlayer, playHookSound } from "@agent-harness/app/features/notifications/HookSounds";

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

test("a completion burst leaves the request channel available and never queues a backlog", async () => {
  let time = 0;
  const played: string[] = [];
  const play = notificationPlayer(async kind => { played.push(kind); }, () => time);
  const done = () => play(NotificationKind.SubagentFinished, HookSound.Default);
  await Promise.all(Array.from({ length: 128 }, done));
  await play(NotificationKind.ApprovalNeeded, HookSound.Chime);
  time = 2999;
  await done();
  time = 3000;
  await done();
  expect(played).toEqual([NotificationKind.SubagentFinished, NotificationKind.ApprovalNeeded, NotificationKind.SubagentFinished]);
});

test("a failed sound releases the player", async () => {
  let time = 0;
  const play = notificationPlayer(async () => { if (!time) throw new Error("offline"); }, () => time);
  await expect(play(NotificationKind.TurnFinished, HookSound.Default)).rejects.toThrow("offline");
  time = 3100;
  await play(NotificationKind.TurnFinished, HookSound.Default);
});
