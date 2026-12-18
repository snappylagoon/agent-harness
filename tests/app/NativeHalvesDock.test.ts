import { afterEach, expect, test } from "bun:test";
import { NativeHalfPhase as P, createNativeHalves } from "@agent-harness/app/features/native/Halves";
import { dockOnScreen, onDockChange, setDockController } from "@agent-harness/app/features/layout/useDockKeys";

const tick = () => new Promise((resolve) => setTimeout(resolve, 2));
const dock = { scope: { kind: "home" } as never, api: () => null };
afterEach(() => setDockController(null));

function world() {
  const w = { binds: 0, unbinds: 0, slowUnbind: false, unbound: false };
  const halves = createNativeHalves(
    [{ id: "computer", bind: async () => { w.binds++; }, unbind: async () => { w.unbinds++; if (w.slowUnbind) { await tick(); w.unbound = true; } } }],
    { bindWhen: dockOnScreen },
  );
  const off = onDockChange(() => halves.dockChanged());
  return { w, halves, off };
}

test("no dock: no bind; the dock mounts: one bind; the dock goes: one unbind", async () => {
  const { w, halves, off } = world();
  halves.start(); await tick();
  expect(w.binds).toBe(0);
  setDockController(dock); await tick();
  expect([w.binds, halves.state("computer").phase]).toEqual([1, P.Bound]);
  setDockController(null); await tick();
  expect([w.unbinds, halves.state("computer").phase]).toEqual([1, P.Idle]);
  off();
});

test("stop awaits the unbind", async () => {
  const { w, halves, off } = world();
  w.slowUnbind = true;
  setDockController(dock); await tick();
  await halves.stop();
  expect(w.unbound).toBe(true);
  off();
});
