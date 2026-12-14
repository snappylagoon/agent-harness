import { expect, test } from "bun:test";
import { managedPriorAssertionSchema, managedPriorCaptureSchema } from "../../scripts/selfedit/PriorContract";

const process = { pid: 3, createdAt: "123456" }, owner = { pid: 1, createdAt: "123450" };
const unchanged = { kind: "unchanged", snapshotId: "a".repeat(64), jobId: "job", attempt: 1, deploymentId: `deployment:${"b".repeat(48)}`,
  lease: { owner, sourceGeneration: 2, generation: 2 }, controller: { launchId: "controller", generation: 1, process: { pid: 2, createdAt: "123455" } },
  engine: { launchId: "prior", connectionRef: "prior-ref", generation: 1, process, buildId: "baseline", artifactDigest: "c".repeat(64) },
  offer: { version: 1, clientTier: "desktop", owner, sourceGeneration: 1, leaseGeneration: 1, connectionRef: "prior-ref", generation: 1, process, buildId: "baseline", artifactDigest: "c".repeat(64), context: { kind: "bootstrap" } } };

test("prior-engine proof contracts preserve an opaque capture and distinct current lease", () => {
  expect(managedPriorCaptureSchema.parse({ kind: "captured", snapshotId: unchanged.snapshotId })).toEqual({ kind: "captured", snapshotId: unchanged.snapshotId });
  expect(managedPriorAssertionSchema.safeParse(unchanged).success).toBe(true);
  expect(managedPriorAssertionSchema.parse({ kind: "unavailable" })).toEqual({ kind: "unavailable" });
});
test.each(["snapshot", "engine", "owner", "build", "tier", "counter", "extra", "offer_extra"])("prior proof rejects inconsistent %s metadata", kind => {
  const value = structuredClone(unchanged);
  if (kind === "snapshot") value.snapshotId = "opaque-but-malformed";
  if (kind === "engine") value.engine.process = { ...value.engine.process, createdAt: "999" };
  if (kind === "owner") value.lease.owner = { ...value.lease.owner, createdAt: "999" };
  if (kind === "build") value.engine.buildId = "replacement";
  if (kind === "tier") value.offer.clientTier = "api_fixture";
  if (kind === "counter") value.lease.sourceGeneration = 1;
  const input = kind === "extra" ? { ...value, token: "forbidden" } : kind === "offer_extra" ? { ...value, offer: { ...value.offer, token: "forbidden" } } : value;
  expect(managedPriorAssertionSchema.safeParse(input).success).toBe(false);
});
