import { selfEditDriverExecutionSchema, SelfEditDriverExecutionKind } from "./DriverRegistration";
import { startSelfEditDriver } from "./Driver";
import type { SelfEditDriver, SelfEditDriverPorts } from "./Driver";
import { isDeepStrictEqual } from "node:util";
import { bindDriverDiscoveryTransport } from "./DriverTransport";
import type { SelfEditDriverDiscoveryPorts } from "./DriverDiscovery";

export function discoveryPortsFromTransport(input: { endpoint: string; capability: string; signal: AbortSignal; fetch?: typeof fetch }): Pick<SelfEditDriverDiscoveryPorts, "scan" | "subscribe"> {
  return bindDriverDiscoveryTransport(input);
}

export async function startFullSelfEditDriver(input: { execution: unknown; ports?: SelfEditDriverPorts; signal?: AbortSignal }): Promise<SelfEditDriver> {
  const execution = selfEditDriverExecutionSchema.parse(input.execution);
  if (execution.kind !== SelfEditDriverExecutionKind.SelfEdit) throw new Error("self_edit_driver_execution_disabled");
  if (!input.ports) throw new Error("self_edit_driver_native_adapter_unavailable");
  if (!isDeepStrictEqual(execution, selfEditDriverExecutionSchema.parse(input.ports.execution))) throw new Error("self_edit_driver_registration_mismatch");
  return startSelfEditDriver(input.ports, input.signal);
}

export async function runFullSelfEditDriver(input: Parameters<typeof startFullSelfEditDriver>[0]): Promise<void> {
  const driver = await startFullSelfEditDriver(input);
  try { await driver.done; } finally { await driver.close(); }
}

if (import.meta.main) {
  process.stderr.write("self_edit_driver_native_adapter_unavailable\n"); process.exitCode = 1;
}
