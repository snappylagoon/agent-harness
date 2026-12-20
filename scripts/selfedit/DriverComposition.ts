import { isDeepStrictEqual } from "node:util";
import { selfEditDriverExecutionSchema, SelfEditDriverExecutionKind } from "./DriverRegistration";
import type { SelfEditDriverPorts } from "./Driver";

export const SELF_EDIT_DRIVER_PORT_NAMES = ["scope", "discovery", "assertScope", "readCanonical", "recover", "source", "cancel", "swap", "prior", "catchUp",
  "assertStopped", "release", "publish", "close"] as const;
export type SelfEditDriverCompositionInput = Omit<SelfEditDriverPorts, "execution"> & {
  readonly registration: unknown;
  readonly execution: unknown;
};
export function composeSelfEditDriverPorts(input: Partial<SelfEditDriverCompositionInput>): SelfEditDriverPorts {
  for (const name of SELF_EDIT_DRIVER_PORT_NAMES) if (input[name] === undefined || input[name] === null) throw new Error("self_edit_driver_native_adapter_unavailable");
  if (input.execution === undefined || input.registration === undefined) throw new Error("self_edit_driver_native_adapter_unavailable");
  const execution = selfEditDriverExecutionSchema.parse(input.execution), registration = selfEditDriverExecutionSchema.parse(input.registration);
  if (execution.kind !== SelfEditDriverExecutionKind.SelfEdit) throw new Error("self_edit_driver_execution_disabled");
  if (!isDeepStrictEqual(execution, registration)) throw new Error("self_edit_driver_registration_mismatch");
  const { prior, ...rest } = input as SelfEditDriverCompositionInput;
  if (typeof prior.capturePrior !== "function" || typeof prior.assertPriorUnchanged !== "function") throw new Error("self_edit_driver_native_adapter_unavailable");
  const { registration: _registration, execution: _execution, ...ports } = rest;
  void _registration; void _execution;
  return { ...ports, execution, prior };
}
