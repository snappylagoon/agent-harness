import { describe, expect, expectTypeOf, test } from "bun:test";
import type { Bus } from "@agent-harness/event-bus";
import type { IComputerActionView, IComputerAutomationPort, IComputerGeneration } from "@agent-harness/kernel";
import { computerHostUnavailable, computerStatusReason, createComputerAutomationPort, type ComputerPortDeps } from "../../packages/host/src/computer/Port";
import { SecretPlaceholders } from "../../packages/host/src/browser/Secrets";

const caller = { kind: "user", id: "u" } as never;
const controller = { controllerInstanceId: "c1", controllerEpoch: 1 };

/** The port over fakes: counts the restriction reads and records what `prepare` was given. */
function fixture(options: { controller?: typeof controller | null; os?: boolean; elevated?: boolean; runFails?: boolean; secrets?: SecretPlaceholders; screenshots?: () => boolean; records?: Record<string, unknown>; bytes?: Uint8Array } = {}) {
  const seen: Record<string, unknown>[] = [];
  const reads = { restriction: 0 };
  const session = { id: "s1", tenant: "t", sessionType: "chat" };
  const services = { sessionId: "s1", turnId: "turn1", run: async (_scope: unknown, work: (env: unknown) => unknown) => { if (options.runFails === true) throw new Error("journal read failed"); return work({}); } };
  const deps = {
    relay: { authority: () => ({ tenant: "t", controller: options.controller === undefined ? controller : options.controller }) },
    bus: async () => ({}) as Bus,
    turn: () => ({ session, services }),
    secrets: () => options.secrets,
    os: () => options.os ?? true,
    elevated: () => options.elevated ?? false,
    restriction: async () => { reads.restriction++; return undefined; },
    ...(options.screenshots === undefined ? {} : { screenshots: options.screenshots }),
    ops: { record: async (_env: unknown, input: { id: string }) => { const found = options.records?.[input.id]; if (found === undefined) throw new Error("missing"); return found; }, readCapture: async () => ({ data: options.bytes ?? new Uint8Array([1, 2, 3]) }), prepare: async (_env: unknown, input: Record<string, unknown>) => { seen.push(input); return { id: "a1" }; } },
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
    expect(Object.keys(port).sort()).toEqual(["begin", "beginWhenBound", "checkSecrets", "redact"]);
    expect(Object.keys(generationOf(port)).sort()).toEqual(["await", "cancelAll", "capture", "check", "pixels", "prepare", "restriction"]);
  });

  test.each([
    ["no screenshots dep", undefined, false],
    ["consent off", () => false, false],
    ["consent on", () => true, true],
  ] as const)("the implicit grant is minted with the pixel flag: %s", async (_name, screenshots, expected) => {
    const { port, seen } = fixture(screenshots === undefined ? {} : { screenshots });
    await generationOf(port).prepare({ callId: "c", caller, action: { kind: "attach", windowId: "w1", mode: "observe" }, screenshots: true } as never);
    expect(seen[0]!["screenshots"]).toBe(expected);
  });

  const ready = { kind: "capture", sessionId: "s1", identity: { grantId: "g1" }, state: { phase: "ready", blobKey: "k" } };
  const grant = { kind: "grant", sessionId: "s1", screenshots: true, expiresAt: Date.now() + 60_000, state: { phase: "approved" } };
  test.each([
    ["consent on and ready", { cc1: ready, g1: grant }, true],
    ["the grant has no consent", { cc1: ready, g1: { ...grant, screenshots: false } }, false],
    ["the grant is revoked", { cc1: ready, g1: { ...grant, state: { phase: "revoked" } } }, false],
    ["the grant expired", { cc1: ready, g1: { ...grant, expiresAt: Date.now() - 1 } }, false],
    ["the grant is of another session", { cc1: ready, g1: { ...grant, sessionId: "s2" } }, false],
    ["the capture is not ready", { cc1: { ...ready, state: { phase: "staged" } }, g1: grant }, false],
    ["the capture is of another session", { cc1: { ...ready, sessionId: "s2" }, g1: grant }, false],
    ["the capture is unknown", { g1: grant }, false],
  ] as const)("pixels: %s gives %p", async (_name, records, given) => {
    const bytes = new Uint8Array([9, 8, 7]);
    const { port } = fixture({ records, bytes });
    const pixels = await generationOf(port).pixels("cc1", caller);
    expect(pixels !== null).toBe(given);
    if (given) expect(pixels).toEqual({ mediaType: "image/png", data: bytes });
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
    ["no controller", "turn1", { controller: null }, "no_controller"],
    ["no turn id", undefined, {}, "no_turn"],
    ["a turn id of another turn", "other", {}, "no_turn"],
    ["no turn id and no controller (the turn is named first)", undefined, { controller: null }, "no_turn"],
  ] as const)("begin answers unavailable with %s", (_name, turnId, options, reason) => {
    expect(fixture(options).port.begin("s1", turnId)).toEqual({ unavailable: true, reason });
  });

  describe("the wait for a late bind", () => {
    /** A relay whose `waitForController` binds the controller after `afterMs`, or never. */
    const lateFixture = (afterMs: number | null, bindWaitMs: number) => {
      let current: typeof controller | null = null;
      const lines: string[] = [];
      const waiters: (() => void)[] = [];
      const relay = {
        authority: () => ({ tenant: "t", controller: current }),
        waitForController: (timeoutMs: number, signal?: AbortSignal) => new Promise<boolean>(resolve => {
          const finish = () => resolve(current !== null);
          const timer = setTimeout(finish, timeoutMs);
          signal?.addEventListener("abort", () => { clearTimeout(timer); resolve(false); }, { once: true });
          waiters.push(() => { clearTimeout(timer); finish(); });
        }),
      };
      if (afterMs !== null) setTimeout(() => { current = controller; for (const wake of waiters) wake(); }, afterMs);
      const session = { id: "s1", tenant: "t", sessionType: "chat" };
      const services = { sessionId: "s1", turnId: "turn1", run: async (_scope: unknown, work: (env: unknown) => unknown) => work({}) };
      const port = createComputerAutomationPort({ relay, bindWaitMs, log: line => lines.push(line), bus: async () => ({}) as Bus, turn: () => ({ session, services }), os: () => true, restriction: async () => undefined } as unknown as ComputerPortDeps);
      return { port, lines };
    };
    test("a controller that binds inside the window gives a generation in the same turn", async () => {
      const { port } = lateFixture(20, 2000);
      const started = await port.beginWhenBound!("s1", "turn1", new AbortController().signal);
      expect("unavailable" in started).toBe(false);
    });
    test("no bind inside the window ends no_controller after the wait, with one log line naming the reason and the session", async () => {
      const { port, lines } = lateFixture(null, 30);
      const began = Date.now();
      expect(await port.beginWhenBound!("s1", "turn1", new AbortController().signal)).toEqual({ unavailable: true, reason: "no_controller" });
      expect(Date.now() - began).toBeGreaterThanOrEqual(25);
      expect(lines).toEqual(["computer begin refused: reason=no_controller session=s1"]);
    });
    test("an abort ends the wait at once with no_controller", async () => {
      const { port } = lateFixture(null, 10_000);
      const abort = new AbortController();
      const pending = port.beginWhenBound!("s1", "turn1", abort.signal);
      abort.abort();
      expect(await pending).toEqual({ unavailable: true, reason: "no_controller" });
    });
    test("no turn does not wait", async () => {
      const { port } = lateFixture(null, 10_000);
      expect(await port.beginWhenBound!("s1", undefined, new AbortController().signal)).toEqual({ unavailable: true, reason: "no_turn" });
    });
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

  test.each(["drive", "observe"] as const)("an attach in %s mode reaches the journal", async mode => {
    const { port, seen } = fixture();
    await generationOf(port).prepare({ callId: "c", caller, action: { kind: "attach", windowId: "w1", mode } });
    expect(seen).toHaveLength(1);
  });

  test.each([
    ["not Windows", { os: false, elevated: false, controller: true }, "os", "os"],
    ["an elevated host", { os: true, elevated: true, controller: true }, "elevated_host", "elevated_host"],
    ["os wins over elevated", { os: false, elevated: true, controller: false }, "os", "os"],
    ["no controller", { os: true, elevated: false, controller: false }, undefined, "no_controller"],
    ["available", { os: true, elevated: false, controller: true }, undefined, undefined],
  ] as const)("the unavailable reason with %s", (_name, facts, host, status) => {
    expect(computerHostUnavailable(facts.os, facts.elevated)).toBe(host);
    expect(computerStatusReason(facts)).toBe(status);
  });

  test.each([
    ["a deny", { runFails: false }, { kind: "key", key: "Alt+F4" }, "hard_deny_destructive_combo"],
    ["a confirm", { runFails: false }, { kind: "key", key: "Ctrl+W" }, "confirm_key_combo"],
    ["a gate error (fail closed)", { runFails: true }, { kind: "key", key: "Ctrl+C" }, "deny_gate_error"],
  ] as const)("%s refuses the action and writes no journal record", async (_name, options, action, rule) => {
    const { port, seen } = fixture(options);
    await expect(generationOf(port).prepare({ callId: "c", caller, targetId: "t1", action } as never)).rejects.toThrow(rule);
    expect(seen).toHaveLength(0);
  });

  test("a safe key is allowed and reaches the journal", async () => {
    const { port, seen } = fixture();
    await generationOf(port).prepare({ callId: "c", caller, action: { kind: "key", key: "Ctrl+C" } } as never);
    expect(seen).toHaveLength(1);
  });

  describe("secrets", () => {
    const secrets = new SecretPlaceholders();
    const placeholder = secrets.register("pw", "hunter2-value");
    test("an unknown placeholder is refused early", () => {
      const { port } = fixture({ secrets });
      expect(() => port.checkSecrets("{{secret:missing}}")).toThrow();
      expect(() => port.checkSecrets(`use ${placeholder}`)).not.toThrow();
    });
    test("the value is absent from the journal input and from a redacted text", async () => {
      const { port, seen } = fixture({ secrets });
      await generationOf(port).prepare({ callId: "c", caller, action: { kind: "type", elementRef: "e1", text: `pass ${placeholder}` } } as never);
      expect(JSON.stringify(seen)).not.toContain("hunter2-value");
      expect(JSON.stringify(seen)).toContain(placeholder);
      expect(port.redact("typed hunter2-value")).toBe(`typed ${placeholder}`);
    });
  });
});
