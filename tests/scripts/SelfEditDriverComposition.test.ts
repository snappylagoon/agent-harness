import { expect, test } from "bun:test";
import { composeSelfEditDriverPorts, SELF_EDIT_DRIVER_PORT_NAMES } from "../../scripts/selfedit/DriverComposition";

const ref = (name: string) => ({ path: `C:/driver-fixture/${name}.json`, digest: "a".repeat(64) });
const execution = { kind: "self_edit" as const, configuration: ref("c"), sourceWorker: ref("d"), runtimeWorker: ref("e"), storageWorker: ref("f") };
const full = () => ({ execution, registration: structuredClone(execution), scope: { tenant: "t", deploymentId: "d" }, discovery: { scan: async () => ({}), subscribe: async function* () {} },
  assertScope: async () => {}, readCanonical: async () => ({}), recover: async () => ({ kind: "none" }), source: async () => ({}), cancel: async () => ({}), swap: async () => ({}),
  prior: { capturePrior: async () => ({ kind: "unavailable" }), assertPriorUnchanged: async () => ({ kind: "unavailable" }) },
  catchUp: async () => ({}), assertStopped: async () => ({}), release: async () => ({}), publish: async () => ({}), close: async () => {} }) as never;

test("a complete composition returns the ports with the registered execution", () => {
  const ports = composeSelfEditDriverPorts(full());
  expect(ports.execution).toEqual(execution);
  expect("registration" in ports).toBe(false);
});
test.each(SELF_EDIT_DRIVER_PORT_NAMES)("missing %s throws native adapter unavailable", name => {
  const input = full() as Record<string, unknown>; delete input[name];
  expect(() => composeSelfEditDriverPorts(input as never)).toThrow("self_edit_driver_native_adapter_unavailable");
});
test("nothing is composed by default", () => { expect(() => composeSelfEditDriverPorts({})).toThrow("self_edit_driver_native_adapter_unavailable"); });
test("prior ports must be functions", () => {
  expect(() => composeSelfEditDriverPorts({ ...(full() as object), prior: {} } as never)).toThrow("self_edit_driver_native_adapter_unavailable");
});
test.each([
  ["registration mismatch", { registration: { ...execution, storageWorker: ref("a") } }, "self_edit_driver_registration_mismatch"],
  ["bootstrap-only execution", { execution: { kind: "bootstrap_only" }, registration: { kind: "bootstrap_only" } }, "self_edit_driver_execution_disabled"],
] as const)("%s is refused", (_name, patch, message) => {
  expect(() => composeSelfEditDriverPorts({ ...(full() as object), ...patch } as never)).toThrow(message);
});
