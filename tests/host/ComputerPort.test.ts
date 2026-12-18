import { describe, expect, expectTypeOf, test } from "bun:test";
import type { Bus } from "@agent-harness/event-bus";
import type { IComputerActionView, IComputerAutomationPort, IComputerGeneration } from "@agent-harness/kernel";
import { createComputerAutomationPort, type ComputerPortDeps } from "../../packages/host/src/computer/Port";

const caller = { kind: "user", id: "u" } as never;
const controller = { controllerInstanceId: "c1", controllerEpoch: 1 };

/** The port over fakes: counts the restriction reads and records what `prepare` was given. */
function fixture(options: { controller?: typeof controller | null; os?: boolean; elevated?: boolean } = {}) {
  const seen: Record<string, unknown>[] = [];
  const reads = { restriction: 0 };
  const session = { id: "s1", tenant: "t", sessionType: "chat" };
  const services = { sessionId: "s1", turnId: "turn1", run: async (_scope: unknown, work: (env: unknown) => unknown) => work({}) };
  const deps = {
    relay: { authority: () => ({ tenant: "t", controller: options.controller === undefined ? controller : options.controller }) },
    bus: async () => ({}) as Bus,
    turn: () => ({ session, services }),
    os: () => options.os ?? true,
    elevated: () => options.elevated ?? false,
    restriction: async () => { reads.restriction++; return undefined; },
    ops: { prepare: async (_env: unknown, input: Record<string, unknown>) => { seen.push(input); return { id: "a1" }; } },
  } as unknown as ComputerPortDeps;
  return { port: createComputerAutomationPort(deps), seen, reads };
}
const generationOf = (port: IComputerAutomationPort) => port.begin("s1", "turn1") as IComputerGeneration;

describe("the computer port", () => {
  test("its types expose no env, relay, bus, controller, identity or repository", () => {
    type Members = keyof IComputerAutomationPort | keyof IComputerGeneration | keyof IComputerActionView;
    type Forbidden = "env" | "relay" | "bus" | "controller" | "identity" | "repository" | "uow";
    expectTypeOf<Extract<Members, Forbidden>>().toEqualTypeOf<never>();
    const { port } = fixture();
    expect(Object.keys(port).sort()).toEqual(["begin", "checkSecrets", "redact"]);
    expect(Object.keys(generationOf(port)).sort()).toEqual(["await", "cancelAll", "capture", "check", "prepare", "restriction"]);
  });

  test.each([true, false])("a hostile implicitConsent: %p in the call is ignored: the host sets true", async (hostile) => {
    const { port, seen } = fixture();
    await generationOf(port).prepare({ callId: "c", caller, action: { kind: "apps" }, implicitConsent: hostile } as never);
    expect(seen).toHaveLength(1);
    expect(seen[0]!["implicitConsent"]).toBe(true);
  });

  test.each([
    ["not Windows", "turn1", { os: false }, "os"],
    ["a host that runs elevated", "turn1", { elevated: true }, "elevated_host"],
    ["no controller", "turn1", { controller: null }, "no_owner"],
    ["no turn id", undefined, {}, "no_owner"],
    ["a turn id of another turn", "other", {}, "no_owner"],
  ] as const)("begin answers unavailable with %s", (_name, turnId, options, reason) => {
    expect(fixture(options).port.begin("s1", turnId)).toEqual({ unavailable: true, reason });
  });

  test("the restriction is not read in begin and is read once at the first prepare", async () => {
    const { port, reads } = fixture();
    const started = generationOf(port);
    expect(reads.restriction).toBe(0);
    await started.prepare({ callId: "c1", caller, action: { kind: "apps" } });
    await started.prepare({ callId: "c2", caller, action: { kind: "apps" } });
    await started.restriction();
    expect(reads.restriction).toBe(1);
  });
});
