import { expect, test } from "bun:test";
import { NativeHalfEvent as E, NativeHalfPhase as P, backoffMs, createNativeHalves, nextNativeHalfState } from "@agent-harness/app/features/native/Halves";
import type { NativeHalfEvent, NativeHalfState } from "@agent-harness/app/features/native/Halves";

const idle: NativeHalfState = { phase: P.Idle };
const binding: NativeHalfState = { phase: P.Binding, attempt: 2, id: 7 };
const bound: NativeHalfState = { phase: P.Bound };
const backoff: NativeHalfState = { phase: P.Backoff, attempt: 2, reason: "x" };
const unbinding: NativeHalfState = { phase: P.Unbinding };
const ev = (kind: NativeHalfEvent["kind"], id = 7): NativeHalfEvent =>
  kind === E.Failed ? { kind, id, reason: "no" } : kind === E.DockHidden || kind === E.Stop || kind === E.Unbound ? { kind } : ({ kind, id } as NativeHalfEvent);

test.each([
  ["idle + dock shown", idle, E.DockShown, P.Binding],
  ["binding + bound", binding, E.Bound, P.Bound],
  ["binding + failed", binding, E.Failed, P.Backoff],
  ["backoff + timer", backoff, E.Timer, P.Binding],
  ["backoff + dock hidden", backoff, E.DockHidden, P.Idle],
  ["binding + dock hidden", binding, E.DockHidden, P.Idle],
  ["bound + bus reopened", bound, E.BusReopened, P.Binding],
  ["bound + host restarted", bound, E.HostRestarted, P.Binding],
  ["binding + bus reopened", binding, E.BusReopened, P.Binding],
  ["bound + dock hidden", bound, E.DockHidden, P.Unbinding],
  ["bound + stop", bound, E.Stop, P.Unbinding],
  ["unbinding + unbound", unbinding, E.Unbound, P.Idle],
  ["idle + stop", idle, E.Stop, P.Idle],
  ["binding + stop", binding, E.Stop, P.Idle],
  ["backoff + stop", backoff, E.Stop, P.Idle],
])("%s", (_name, from, kind, to) => {
  expect(nextNativeHalfState(from, ev(kind)).phase).toBe(to);
});

test.each([
  [idle, E.Bound], [idle, E.Failed], [idle, E.Timer], [idle, E.DockHidden], [idle, E.BusReopened], [idle, E.Unbound],
  [binding, E.DockShown], [binding, E.Timer], [binding, E.Unbound],
  [bound, E.DockShown], [bound, E.Bound], [bound, E.Failed], [bound, E.Timer], [bound, E.Unbound],
  [backoff, E.DockShown], [backoff, E.Bound], [backoff, E.Failed], [backoff, E.BusReopened], [backoff, E.Unbound],
  [unbinding, E.DockShown], [unbinding, E.Bound], [unbinding, E.Timer], [unbinding, E.DockHidden], [unbinding, E.BusReopened], [unbinding, E.Stop],
] as const)("any other pair leaves the state: %j + %s", (from, kind) => {
  expect(nextNativeHalfState(from, ev(kind))).toBe(from);
});

test("a stale Bound or Failed of an older attempt changes nothing", () => {
  expect(nextNativeHalfState(binding, { kind: E.Bound, id: 6 })).toBe(binding);
  expect(nextNativeHalfState(binding, { kind: E.Failed, id: 6, reason: "old" })).toBe(binding);
});

test.each([[1, 1000], [2, 2000], [3, 4000], [4, 8000], [5, 30_000], [9, 30_000]])("backoff of attempt %i is %i ms", (attempt, ms) => {
  expect(backoffMs(attempt)).toBe(ms);
});

const tick = () => new Promise((resolve) => setTimeout(resolve, 2));

function world(bindResults: (n: number) => boolean) {
  const timers: { run: () => void; ms: number; live: boolean }[] = [];
  const w = { dock: true, binds: 0, unbinds: 0, logs: [] as string[], timers };
  const halves = createNativeHalves(
    [{ id: "computer", bind: async () => { if (!bindResults(++w.binds)) throw new Error("nope"); }, unbind: async () => { w.unbinds++; } }],
    {
      bindWhen: () => w.dock, log: (m) => w.logs.push(m),
      setTimer: (run, ms) => { const t = { run, ms, live: true }; timers.push(t); return t; },
      clearTimer: (h) => { (h as { live: boolean }).live = false; },
    },
  );
  const fire = async (): Promise<void> => { const t = timers.filter((x) => x.live).at(-1)!; t.live = false; t.run(); await tick(); };
  return { w, halves, fire };
}

test("a failed bind is logged once and retried at 1, 2, 4, 8 then 30 s; success stops the retries", async () => {
  const { w, halves, fire } = world((n) => n >= 6);
  halves.start(); await tick();
  const waits: number[] = [];
  for (let i = 0; i < 5; i++) { waits.push(w.timers.filter((t) => t.live).at(-1)!.ms); await fire(); }
  expect(waits).toEqual([1000, 2000, 4000, 8000, 30_000]);
  expect(w.logs.length).toBe(1);
  expect(halves.state("computer").phase).toBe(P.Bound);
  expect(w.timers.filter((t) => t.live)).toEqual([]);
});

test("dock hidden clears the timer; a hidden bound half unbinds once", async () => {
  const { w, halves } = world((n) => n > 1);
  halves.start(); await tick();
  expect(w.timers.filter((t) => t.live).length).toBe(1);
  w.dock = false; halves.dockChanged();
  expect(w.timers.filter((t) => t.live)).toEqual([]);
  expect(halves.state("computer").phase).toBe(P.Idle);
  w.dock = true; halves.dockChanged(); await tick();
  expect(halves.state("computer").phase).toBe(P.Bound);
  w.dock = false; halves.dockChanged(); await tick();
  expect([w.unbinds, halves.state("computer").phase]).toEqual([1, P.Idle]);
});

test("a second failure series logs again only after a Bound or a hidden dock", async () => {
  const { w, halves, fire } = world((n) => n === 3);
  halves.start(); await tick(); await fire(); await fire(); // fail, fail, bound
  expect(halves.state("computer").phase).toBe(P.Bound);
  expect(w.logs.length).toBe(1);
  halves.lost(); halves.start(); await tick(); // fails: a new series after Bound
  expect(w.logs.length).toBe(2);
  await fire(); // fails again: same series
  expect(w.logs.length).toBe(2);
  w.dock = false; halves.dockChanged(); w.dock = true; halves.start(); await tick();
  expect(w.logs.length).toBe(3);
});

test("a lost bus binds again at the next start; the late answer of the old bind is ignored", async () => {
  let release = (): void => undefined;
  let calls = 0;
  const halves = createNativeHalves([{ id: "computer", bind: () => (++calls === 1 ? new Promise<void>((r) => { release = r; }) : Promise.resolve()) }], { bindWhen: () => true });
  halves.start(); halves.lost(); halves.start(); await tick();
  release(); await tick();
  expect([calls, halves.state("computer").phase]).toEqual([2, P.Bound]);
});

test("stop aborts a bind in flight and awaits the unbind of a bound half", async () => {
  let release = (): void => undefined;
  const a = createNativeHalves([{ id: "computer", bind: () => new Promise<void>((r) => { release = r; }) }], { bindWhen: () => true });
  a.start(); await a.stop(); release(); await tick();
  expect(a.state("computer").phase).toBe(P.Idle);
  let done = false;
  const b = createNativeHalves([{ id: "computer", bind: async () => undefined, unbind: async () => { await tick(); done = true; } }], { bindWhen: () => true });
  b.start(); await tick(); await b.stop();
  expect(done).toBe(true);
});
