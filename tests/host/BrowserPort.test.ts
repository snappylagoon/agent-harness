import { describe, expect, expectTypeOf, test } from "bun:test";
import type { Bus } from "@agent-harness/event-bus";
import type { IBrowserActionView, IBrowserAutomationPort, IBrowserGeneration } from "@agent-harness/kernel";
import { createBrowserAutomationPort, type BrowserPortDeps } from "../../packages/host/src/browser/Port";

const caller = { kind: "user", id: "u" } as never;
const controller = { controllerInstanceId: "c1", controllerEpoch: 1 };

/** The port over fakes: counts the restriction reads and records what `prepare` was given. */
function fixture(options: { controller?: typeof controller | null } = {}) {
  const seen: Record<string, unknown>[] = [];
  const reads = { restriction: 0 };
  const session = { id: "s1", tenant: "t", sessionType: "chat" };
  const services = { sessionId: "s1", turnId: "turn1", run: async (_scope: unknown, work: (env: unknown) => unknown) => work({}) };
  const deps = {
    relay: { authority: () => ({ tenant: "t", controller: options.controller === undefined ? controller : options.controller }) },
    bus: async () => ({}) as Bus,
    turn: () => ({ session, services }),
    restriction: async () => { reads.restriction++; return undefined; },
    ops: { prepare: async (_env: unknown, input: Record<string, unknown>) => { seen.push(input); return { id: "a1" }; } },
  } as unknown as BrowserPortDeps;
  return { port: createBrowserAutomationPort(deps), seen, reads };
}
const generationOf = (port: IBrowserAutomationPort) => port.begin("s1", "turn1") as IBrowserGeneration;

describe("the browser port", () => {
  test("its types expose no env, relay, bus, controller or repository", () => {
    type Members = keyof IBrowserAutomationPort | keyof IBrowserGeneration | keyof IBrowserActionView;
    type Forbidden = "env" | "relay" | "bus" | "controller" | "repository" | "uow";
    expectTypeOf<Extract<Members, Forbidden>>().toEqualTypeOf<never>();
    const { port } = fixture();
    expect(Object.keys(port).sort()).toEqual(["begin", "checkSecrets", "redact"]);
    expect(Object.keys(generationOf(port)).sort()).toEqual(["await", "cancelAll", "capture", "check", "prepare", "restriction"]);
  });

  test("a hostile implicitConsent: false is ignored: the host sets true", async () => {
    const { port, seen } = fixture();
    await generationOf(port).prepare({ callId: "c", caller, action: { kind: "open", url: "https://example.com/" }, implicitConsent: false } as never);
    expect(seen).toHaveLength(1);
    expect(seen[0]!["implicitConsent"]).toBe(true);
  });

  test.each([
    ["no turn id", undefined, {}],
    ["a turn id of another turn", "other", {}],
    ["no controller", "turn1", { controller: null }],
  ] as const)("begin answers unavailable with %s", (_name, turnId, options) => {
    expect(fixture(options).port.begin("s1", turnId)).toEqual({ unavailable: true });
  });

  test("the restriction is not read in begin and is read once at the first prepare", async () => {
    const { port, reads } = fixture();
    const started = generationOf(port);
    expect(reads.restriction).toBe(0);
    await started.prepare({ callId: "c1", caller, action: { kind: "open" } });
    await started.prepare({ callId: "c2", caller, action: { kind: "open" } });
    await started.restriction();
    expect(reads.restriction).toBe(1);
  });
});
