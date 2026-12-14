/** Full-job entry, deliberately separate from DesktopControllerEntry's normal bootstrap-only release inventory. */
import { selfEditDriverExecutionSchema, SelfEditDriverExecutionKind } from "./DriverRegistration";
import { startSelfEditDriver } from "./Driver";
import type { SelfEditDriver, SelfEditDriverPorts } from "./Driver";
import { isDeepStrictEqual } from "node:util";
import { bindDriverDiscoveryTransport } from "./DriverTransport";
import type { SelfEditDriverDiscoveryPorts } from "./DriverDiscovery";

/** Injectable composition: the trusted native insertion passes the endpoint and capability it was registered with; nothing here reads argv or env. */
export function discoveryPortsFromTransport(input: { endpoint: string; capability: string; signal: AbortSignal; fetch?: typeof fetch }): Pick<SelfEditDriverDiscoveryPorts, "scan" | "subscribe"> {
  return bindDriverDiscoveryTransport(input);
}

/** Only the trusted native registration insertion may supply these ports; JSON/argv cannot construct native authority. */
export async function startFullSelfEditDriver(input: { execution: unknown; ports?: SelfEditDriverPorts; signal?: AbortSignal }): Promise<SelfEditDriver> {
  const execution = selfEditDriverExecutionSchema.parse(input.execution);
  if (execution.kind !== SelfEditDriverExecutionKind.SelfEdit) throw new Error("self_edit_driver_execution_disabled");
  if (!input.ports) throw new Error("self_edit_driver_native_adapter_unavailable");
  if (!isDeepStrictEqual(execution, selfEditDriverExecutionSchema.parse(input.ports.execution))) throw new Error("self_edit_driver_registration_mismatch");
  return startSelfEditDriver(input.ports, input.signal);
}

/** Controller lifetime owner: failures trigger the same explicit cleanup path, without polling driver state. */
export async function runFullSelfEditDriver(input: Parameters<typeof startFullSelfEditDriver>[0]): Promise<void> {
  const driver = await startFullSelfEditDriver(input);
  try { await driver.done; } finally { await driver.close(); }
}

if (import.meta.main) {
  // C's fixed registered private adapter is not installed yet. No ad-hoc path, token or public event bypass is accepted.
  process.stderr.write("self_edit_driver_native_adapter_unavailable\n"); process.exitCode = 1;
}
