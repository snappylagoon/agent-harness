import { expect, test } from "bun:test";

import { FRAME_MS, frameScheduler } from "@agent-harness/app/features/chat/Frame";
import type { FrameEnv } from "@agent-harness/app/features/chat/Frame";

function fakeEnv(opts: { raf?: boolean; hidden?: boolean } = {}) {
  const frames = new Map<number, () => void>();
  const timers = new Map<number, { run: () => void; ms: number }>();
  let next = 1;
  let hidden = opts.hidden ?? false;
  const env: FrameEnv = {
    ...(opts.raf === false ? {} : { raf: (run: () => void) => { frames.set(next, run); return next++; }, caf: (id: number) => { frames.delete(id); } }),
    hidden: () => hidden,
    setTimer: (run, ms) => { timers.set(next, { run, ms }); return next++; },
    clearTimer: (id) => { timers.delete(id); },
  };
  return { env, frames, timers, setHidden: (value: boolean) => { hidden = value; }, tick: () => { const runs = [...frames.values()]; frames.clear(); for (const run of runs) run(); } };
}

test("a burst in one frame gives one callback, and only when the frame comes", () => {
  const fake = fakeEnv();
  const scheduler = frameScheduler(fake.env);
  let calls = 0;
  let pending: ReturnType<typeof scheduler.schedule> | undefined;
  for (let i = 0; i < 50; i++) pending ??= scheduler.schedule(() => { calls++; pending = undefined; });
  expect(calls).toBe(0);
  expect(fake.frames.size).toBe(1);
  fake.tick();
  expect(calls).toBe(1);
});

test.each([
  ["rAF is missing", { raf: false }],
  ["the page is hidden", { hidden: true }],
])("the timer runs the flush when %s", (_name, opts) => {
  const fake = fakeEnv(opts);
  const scheduler = frameScheduler(fake.env);
  scheduler.schedule(() => {});
  expect(fake.frames.size).toBe(0);
  expect([...fake.timers.values()].map((t) => t.ms)).toEqual([FRAME_MS]);
});

test("cancel stops the callback on the scheduler that was used", () => {
  const fake = fakeEnv();
  const scheduler = frameScheduler(fake.env);
  let calls = 0;
  scheduler.cancel(scheduler.schedule(() => { calls++; }));
  fake.setHidden(true);
  scheduler.cancel(scheduler.schedule(() => { calls++; }));
  fake.tick();
  expect([calls, fake.frames.size, fake.timers.size]).toEqual([0, 0, 0]);
});
