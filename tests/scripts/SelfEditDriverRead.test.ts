import { expect, test } from "bun:test";
import { bindDriverCanonicalRead } from "../../scripts/selfedit/DriverRead";
import { createDriverReadEnvelope } from "../../scripts/selfedit/DriverReadEnvelope";

const reference = { path: "C:/private/manifest.json", digest: "a".repeat(64) };
test.each(["../outside", "job/other", "job\\other", "", "space job"])("canonical reader refuses unsafe job selector %j before metadata construction", async jobId => {
  let constructed = 0;
  const read = bindDriverCanonicalRead({ execution: { configuration: reference, runtimeWorker: reference }, scope: { tenant: "tenant", deploymentId: "deployment" },
    envelope: async () => { constructed++; return reference; } });
  await expect(read(jobId, new AbortController().signal, { sessionId: "session", attempt: 1 })).rejects.toThrow("driver_canonical_read_unconfirmed");
  expect(constructed).toBe(0);
});

test("already cancelled canonical read creates no metadata or process", async () => {
  let constructed = 0;
  const read = bindDriverCanonicalRead({ execution: { configuration: reference, runtimeWorker: reference }, scope: { tenant: "tenant", deploymentId: "deployment" },
    envelope: async () => { constructed++; return reference; } });
  await expect(read("job", AbortSignal.abort(), { sessionId: "session", attempt: 1 })).rejects.toThrow("driver_canonical_read_unconfirmed"); expect(constructed).toBe(0);
});

test.each([0, -1, 1.5, Number.NaN, Number.POSITIVE_INFINITY, Number.MAX_SAFE_INTEGER + 1])("canonical reader refuses invalid attempt %j before metadata construction", async attempt => {
  let constructed = 0;
  const read = bindDriverCanonicalRead({ execution: { configuration: reference, runtimeWorker: reference }, scope: { tenant: "tenant", deploymentId: "deployment" },
    envelope: async () => { constructed++; return reference; } });
  await expect(read("job", new AbortController().signal, { sessionId: "session", attempt })).rejects.toThrow("driver_canonical_read_unconfirmed");
  expect(constructed).toBe(0);
});

test("canonical metadata receives the recorded attempt without a guessed default", async () => {
  let recorded: number | undefined;
  const read = bindDriverCanonicalRead({ execution: { configuration: reference, runtimeWorker: reference }, scope: { tenant: "tenant", deploymentId: "deployment" },
    envelope: async (_jobId, _signal, request) => { recorded = request.attempt; throw new Error("fixture stop before IO"); } });
  await expect(read("job", new AbortController().signal, { sessionId: "session", attempt: 7 })).rejects.toThrow("driver_canonical_read_unconfirmed");
  expect(recorded).toBe(7);
});

test.each(["", "\n", "x".repeat(2049)])("private read metadata refuses invalid session identity before native context %j", async sessionId => {
  let observed = 0;
  const makeEnvelope = createDriverReadEnvelope({ configuration: reference, tenant: "tenant", deploymentId: "deployment", workingDirectory: "C:/private/work",
    context: async () => { observed++; throw new Error("must not run"); } });
  await expect(makeEnvelope("job", new AbortController().signal, { sessionId, attempt: 1 })).rejects.toThrow("driver_read_envelope_unconfirmed");
  expect(observed).toBe(0);
});

test("cancelled private read metadata never observes native context or creates an operation", async () => {
  let observed = 0;
  const makeEnvelope = createDriverReadEnvelope({ configuration: reference, tenant: "tenant", deploymentId: "deployment", workingDirectory: "C:/private/work",
    context: async () => { observed++; throw new Error("must not run"); } });
  await expect(makeEnvelope("job", AbortSignal.abort(), { sessionId: "session", attempt: 1 })).rejects.toThrow("driver_read_envelope_unconfirmed");
  expect(observed).toBe(0);
});
