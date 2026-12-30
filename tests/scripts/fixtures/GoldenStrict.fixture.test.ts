import { describe, expect, test } from "bun:test";
import { assertLeaseFree, LeaseHeldAcrossExternalError, registerLeaseProbe } from "@agent-harness/core/LeaseGuard";
import { ConnectionTransactions, NestedLeaseError } from "@agent-harness/storage/orm/mikro/Unit";

// Do not enable either guard here: this probe must inherit bunfig.toml's preload.
describe.skipIf(process.env.GOLDEN_STRICT_PROBE !== "1")("strict guards with RSS preload", () => {
  test("nested lease strict guard is active", async () => {
    const connection = new ConnectionTransactions({ nestedGraceMs: 5, timeoutMs: 100 });
    await expect(connection.acquire(undefined, "inner", { label: "outer", held: true, released: false, lease: connection })).rejects.toBeInstanceOf(NestedLeaseError);
  });
  test("external lease strict guard is active", () => {
    registerLeaseProbe(() => ({ label: "outer" }));
    try { expect(() => assertLeaseFree("fixture external work")).toThrow(LeaseHeldAcrossExternalError); }
    finally { registerLeaseProbe(() => null); }
  });
});
