import { expect, test } from "bun:test";
import { NativeHalfEvent as E, NativeHalfPhase as P, createNativeHalves, nextNativeHalfState } from "@agent-harness/app/features/native/Halves";
import type { NativeHalfState } from "@agent-harness/app/features/native/Halves";

const at = (phase: NativeHalfState["phase"]): NativeHalfState => (phase === P.Failed ? { phase, reason: "x" } : { phase });

test.each([
  [P.Unbound, E.Start, P.Binding],
  [P.Failed, E.Start, P.Binding],
  [P.Binding, E.Start, P.Binding],
  [P.Bound, E.Start, P.Bound],
  [P.Binding, E.Bound, P.Bound],
  [P.Unbound, E.Bound, P.Unbound],
  [P.Binding, E.Failed, P.Failed],
  [P.Bound, E.Failed, P.Bound],
  [P.Bound, E.Lost, P.Unbound],
  [P.Binding, E.Stop, P.Unbound],
])("%s + %s -> %s", (from, kind, to) => {
  const event = kind === E.Failed ? { kind, reason: "no" } as const : { kind } as const;
  expect(nextNativeHalfState(at(from), event).phase).toBe(to);
});

const tick = () => new Promise((resolve) => setTimeout(resolve, 5));

test("start binds each half with no action; a window with no chats never binds", async () => {
  for (const [owns, binds] of [[true, 1], [false, 0]] as const) {
    let calls = 0;
    const halves = createNativeHalves([{ id: "computer", bind: async () => { calls++; } }], { bindWhen: () => owns });
    halves.start(); halves.start();
    await tick();
    expect(calls).toBe(binds);
    expect(halves.state("computer").phase).toBe(owns ? P.Bound : P.Unbound);
  }
});

test("a failed bind is recorded, then retried at the next start; a lost bus binds again", async () => {
  let fail = true, calls = 0;
  const halves = createNativeHalves([{ id: "computer", bind: async () => { calls++; if (fail) throw new Error("nope"); } }], { bindWhen: () => true });
  halves.start(); await tick();
  expect(halves.state("computer")).toEqual({ phase: P.Failed, reason: "nope" });
  fail = false; halves.start(); await tick();
  expect(halves.state("computer").phase).toBe(P.Bound);
  halves.lost(); halves.start(); await tick();
  expect(calls).toBe(3);
});

test("a late answer of an old bind changes nothing after a stop", async () => {
  let release = (): void => undefined;
  const halves = createNativeHalves([{ id: "computer", bind: () => new Promise<void>((resolve) => { release = resolve; }) }], { bindWhen: () => true });
  halves.start(); halves.stop(); release(); await tick();
  expect(halves.state("computer").phase).toBe(P.Unbound);
});
