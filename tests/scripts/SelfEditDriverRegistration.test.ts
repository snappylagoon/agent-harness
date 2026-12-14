import { expect, test } from "bun:test";
import { selfEditDriverExecutionSchema } from "../../scripts/selfedit/DriverRegistration";

const reference = { path: "C:/disposable/registered/manifest.json", digest: "a".repeat(64) };
const execution = { kind: "self_edit" as const, configuration: reference, sourceWorker: reference, runtimeWorker: reference, storageWorker: reference };

test("self-edit registration retains all immutable configuration and worker references", () => {
  expect(selfEditDriverExecutionSchema.parse(execution)).toEqual(execution);
});

test("bootstrap-only registration carries no job execution inputs", () => {
  expect(selfEditDriverExecutionSchema.parse({ kind: "bootstrap_only" })).toEqual({ kind: "bootstrap_only" });
  expect(selfEditDriverExecutionSchema.safeParse({ kind: "bootstrap_only", configuration: reference }).success).toBe(false);
});

test.each(["configuration", "sourceWorker", "runtimeWorker", "storageWorker"])("self-edit registration requires exact %s reference", name => {
  const missing: Record<string, unknown> = { ...execution }; delete missing[name];
  expect(selfEditDriverExecutionSchema.safeParse(missing).success).toBe(false);
  expect(selfEditDriverExecutionSchema.safeParse({ ...execution, [name]: { path: reference.path } }).success).toBe(false);
});

test.each(["args", "env", "caller", "approved", "deploymentId"])("execution registration has no %s override", field => {
  expect(selfEditDriverExecutionSchema.safeParse({ ...execution, [field]: "override" }).success).toBe(false);
});
