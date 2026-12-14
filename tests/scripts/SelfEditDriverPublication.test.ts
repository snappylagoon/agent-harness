import { expect, test } from "bun:test";
import { SelfEditPhase as P } from "@agent-harness/core";
import { SelfEditUsageState as U, SelfEditUsageScope, SelfEditUsageUnavailable } from "@agent-harness/sessions/selfedit/Usage";
import type { SelfEditTerminalUsageResult } from "@agent-harness/sessions/selfedit/Usage";
import { bindDriverPublication, driverPublicationSnapshot } from "../../scripts/selfedit/DriverPublication";
import { driverJobFence } from "../../scripts/selfedit/Driver";
import type { DriverCanonicalRead, DriverTerminalPublication } from "../../scripts/selfedit/Driver";
import { driverReadFixture } from "./fixtures/DriverRead";
import { advance } from "../core/SelfEdit.test";

const costUsd = "9007199254740993.200000000000000002";
const priced: SelfEditTerminalUsageResult = { state: U.Priced, scope: SelfEditUsageScope.Terminal, costUsd,
  totals: { messages: 1, inputTokens: 1, outputTokens: 1, cacheReadTokens: 0, cacheWriteTokens: 0, unpricedMessages: 0, costUsd },
  turnIds: ["parent"], turnSequences: [{ turnId: "parent", seq: 9 }] };
function fixture(usage = priced) {
  const read: DriverCanonicalRead = { ...driverReadFixture(advance(13)), terminalUsage: usage }, fence = driverJobFence(read.job);
  const publication: DriverTerminalPublication = { fence, phase: P.Completed, resultReceiptId: "healthy", terminalUsage: usage,
    runtime: read.reference, result: read.completion.references.result, stopped: { fence, runtime: read.reference, evidence: read.reference },
    admission: { kind: "released", fence, commit: read.reference, evidence: read.reference } };
  return { read, publication };
}

// Exact metadata comparison only. These structural fixtures never authorize native publication/admission.
test.each([priced, { state: U.Unavailable, reason: SelfEditUsageUnavailable.Unpriced } satisfies SelfEditTerminalUsageResult])("final receipt preserves %j usage without repricing or zero fallback", usage => {
  const { read, publication } = fixture(usage);
  expect(driverPublicationSnapshot(publication, read).terminalUsage).toEqual(usage);
});

test.each(["nonterminal", "phase", "revision", "receipt", "cost", "result", "stop_runtime", "stop_fence", "admission_fence"])("final receipt snapshot refuses %s mismatch", fault => {
  let { read, publication } = fixture();
  if (fault === "nonterminal") read = driverReadFixture(advance(9));
  if (fault === "phase") publication = { ...publication, phase: P.RolledBack };
  if (fault === "revision") publication = { ...publication, fence: { ...publication.fence, revision: publication.fence.revision + 1 } };
  if (fault === "receipt") publication = { ...publication, resultReceiptId: "other" };
  if (fault === "cost" && publication.terminalUsage.state === U.Priced) publication = { ...publication,
    terminalUsage: { ...publication.terminalUsage, costUsd: "0", totals: { ...publication.terminalUsage.totals, costUsd: "0" } } };
  if (fault === "result") publication = { ...publication, result: { ...publication.result, digest: "b".repeat(64) } };
  if (fault === "stop_runtime") publication = { ...publication, stopped: { ...publication.stopped, runtime: { ...publication.runtime, digest: "b".repeat(64) } } };
  if (fault === "stop_fence") publication = { ...publication, stopped: { ...publication.stopped, fence: { ...publication.fence, revision: publication.fence.revision + 1 } } };
  if (fault === "admission_fence") publication = { ...publication, admission: { ...publication.admission, fence: { ...publication.fence, revision: publication.fence.revision + 1 } } };
  expect(() => driverPublicationSnapshot(publication, read)).toThrow("driver_publication_snapshot_unconfirmed");
});

test("cancelled unchanged admission stays closed before any native context or private publication", async () => {
  const { read, publication } = fixture(); let acquired = 0;
  const publish = bindDriverPublication({ configuration: read.completion.references.manifest, runtimeWorker: read.completion.references.manifest,
    context: async () => { acquired++; throw new Error("must not run"); } });
  await expect(publish({ ...publication, phase: P.Cancelled, admission: { kind: "unchanged", fence: publication.fence, evidence: read.reference } }, new AbortController().signal))
    .rejects.toThrow("driver_terminal_publication_unconfirmed");
  expect(acquired).toBe(0);
});
