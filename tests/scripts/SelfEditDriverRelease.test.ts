import { expect, test } from "bun:test";
import { bindDriverRelease, driverReleaseDecision, DriverReleaseDecision as D, DriverReleaseIntent as I } from "../../scripts/selfedit/DriverRelease";
import { driverJobFence } from "../../scripts/selfedit/Driver";
import { driverReadFixture as readOf } from "./fixtures/DriverRead";
import { advance } from "../core/SelfEdit.test";
import type { ManagedDesktopOffer } from "@agent-harness/app/sidecar/Managed";

test.each([
  [I.Missing, "probation", false, false, D.Dispatch],
  [I.Matching, "probation", false, false, D.Unknown],
  [I.Mismatched, "probation", false, false, D.Unknown],
  [I.Missing, "probation", true, false, D.Unknown],
  [I.Missing, "probation", false, true, D.Unknown],
  [I.Missing, "open", false, true, D.Unknown],
  [I.Mismatched, "open", false, true, D.Unknown],
  [I.Matching, "open", false, false, D.Unknown],
  [I.Matching, "open", false, true, D.Confirmed],
  [I.Matching, "open", true, true, D.Confirmed],
] as const)("release reconciliation %s/%s/writes=%s/native-confirmation=%s => %s", (intent, phase, acceptedUserWrites, releaseConfirmed, expected) => {
  expect(driverReleaseDecision(intent, { phase, acceptedUserWrites, releaseConfirmed })).toBe(expected);
});

// Metadata guard controls only. The ordinary case reaches a refusing owner; no synthetic native release is injected.
test.each(["ordinary", "nonterminal", "bootstrap", "api_fixture", "job", "session", "attempt", "manifest", "not_committed", "changed_job", "wrong_stop"])("admission release %s is scoped before acquiring native authority", async fault => {
  const read = readOf(advance(fault === "nonterminal" ? 9 : 13)), job = read.job;
  let offer: ManagedDesktopOffer = { version: 1, clientTier: "desktop", owner: { pid: 7, createdAt: "12345" }, sourceGeneration: 1, leaseGeneration: 1,
    connectionRef: "connection", generation: 1, process: { pid: 8, createdAt: "23456" }, artifactDigest: "a".repeat(64), buildId: "build",
    context: { kind: "job", jobId: job.jobId, attempt: job.attempt, sessionId: job.sessionId, supervisorReceiptId: "supervisor", cursor: 1, turnIds: [], approvalIds: [] } };
  if (fault === "bootstrap") offer = { ...offer, context: { kind: "bootstrap" } };
  if (fault === "api_fixture") offer = { ...offer, clientTier: "api_fixture" };
  if (offer.context.kind === "job") {
    if (fault === "job") offer = { ...offer, context: { ...offer.context, jobId: "other" } };
    if (fault === "session" && offer.context.kind === "job") offer = { ...offer, context: { ...offer.context, sessionId: "other" } };
    if (fault === "attempt" && offer.context.kind === "job") offer = { ...offer, context: { ...offer.context, attempt: job.attempt + 1 } };
  }
  const committed = { ...read, completion: { ...read.completion, kind: fault === "not_committed" ? "job_read" as const : "runtime_committed" as const } };
  if (fault === "changed_job") committed.job = { ...job, revision: job.revision + 1 };
  const stopped = { fence: driverJobFence(job), runtime: read.reference, evidence: read.reference };
  if (fault === "wrong_stop") stopped.fence = { ...stopped.fence, revision: job.revision + 1 };
  let acquired = 0;
  const release = bindDriverRelease({ configuration: read.completion.references.manifest, runtimeWorker: fault === "manifest" ? { ...read.completion.references.manifest, digest: "b".repeat(64) } : read.completion.references.manifest,
    context: async () => { acquired++; throw new Error("fixture refuses rather than substituting a native owner"); } });
  await expect(release(read, { kind: "release", offer, committed }, stopped, new AbortController().signal)).rejects.toThrow("driver_admission_release_unconfirmed");
  expect(acquired).toBe(fault === "ordinary" ? 1 : 0);
});
