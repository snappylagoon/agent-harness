import { expect, test } from "bun:test";
import { bindDriverCanonicalRead } from "../../scripts/selfedit/DriverRead";

const reference = { path: "C:/private/manifest.json", digest: "a".repeat(64) };
test.each(["../outside", "job/other", "job\\other", "", "space job"])("canonical reader refuses unsafe job selector %j before metadata construction", async jobId => {
  let constructed = 0;
  const read = bindDriverCanonicalRead({ execution: { configuration: reference, runtimeWorker: reference }, scope: { tenant: "tenant", deploymentId: "deployment" },
    envelope: async () => { constructed++; return reference; } });
  await expect(read(jobId, new AbortController().signal, 1)).rejects.toThrow("driver_canonical_read_unconfirmed");
  expect(constructed).toBe(0);
});

test("already cancelled canonical read creates no metadata or process", async () => {
  let constructed = 0;
  const read = bindDriverCanonicalRead({ execution: { configuration: reference, runtimeWorker: reference }, scope: { tenant: "tenant", deploymentId: "deployment" },
    envelope: async () => { constructed++; return reference; } });
  await expect(read("job", AbortSignal.abort(), 1)).rejects.toThrow("driver_canonical_read_unconfirmed"); expect(constructed).toBe(0);
});

test.each([0, -1, 1.5, Number.NaN, Number.POSITIVE_INFINITY, Number.MAX_SAFE_INTEGER + 1])("canonical reader refuses invalid attempt %j before metadata construction", async attempt => {
  let constructed = 0;
  const read = bindDriverCanonicalRead({ execution: { configuration: reference, runtimeWorker: reference }, scope: { tenant: "tenant", deploymentId: "deployment" },
    envelope: async () => { constructed++; return reference; } });
  await expect(read("job", new AbortController().signal, attempt)).rejects.toThrow("driver_canonical_read_unconfirmed");
  expect(constructed).toBe(0);
});

test("canonical metadata receives the recorded attempt without a guessed default", async () => {
  let recorded: number | undefined;
  const read = bindDriverCanonicalRead({ execution: { configuration: reference, runtimeWorker: reference }, scope: { tenant: "tenant", deploymentId: "deployment" },
    envelope: async (_jobId, _signal, attempt) => { recorded = attempt; throw new Error("fixture stop before IO"); } });
  await expect(read("job", new AbortController().signal, 7)).rejects.toThrow("driver_canonical_read_unconfirmed");
  expect(recorded).toBe(7);
});
