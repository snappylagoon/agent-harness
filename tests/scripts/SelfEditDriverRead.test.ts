import { expect, test } from "bun:test";
import { bindDriverCanonicalRead } from "../../scripts/selfedit/DriverRead";

const reference = { path: "C:/private/manifest.json", digest: "a".repeat(64) };
test.each(["../outside", "job/other", "job\\other", "", "space job"])("canonical reader refuses unsafe job selector %j before metadata construction", async jobId => {
  let constructed = 0;
  const read = bindDriverCanonicalRead({ execution: { configuration: reference, runtimeWorker: reference }, scope: { tenant: "tenant", deploymentId: "deployment" },
    envelope: async () => { constructed++; return reference; } });
  await expect(read(jobId, new AbortController().signal)).rejects.toThrow("driver_canonical_read_unconfirmed");
  expect(constructed).toBe(0);
});

test("already cancelled canonical read creates no metadata or process", async () => {
  let constructed = 0;
  const read = bindDriverCanonicalRead({ execution: { configuration: reference, runtimeWorker: reference }, scope: { tenant: "tenant", deploymentId: "deployment" },
    envelope: async () => { constructed++; return reference; } });
  await expect(read("job", AbortSignal.abort())).rejects.toThrow("driver_canonical_read_unconfirmed"); expect(constructed).toBe(0);
});
