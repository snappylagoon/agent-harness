import { createInterface } from "node:readline";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { NativePromotionFence } from "../../../scripts/selfedit/Lock";
import { SelfEditSourceGit } from "../../../scripts/selfedit/SourceGit";
import { publishSwapFile } from "../../../scripts/selfedit/SwapFiles";
import type { SelfEditJob } from "@agent-harness/core";
import type { FinalCommitProof } from "../../../scripts/selfedit/Integrate";
const spec = JSON.parse(readFileSync(process.argv[2]!, "utf8")) as { binary: string; deployment: string; ready: string; done: string; job: SelfEditJob; proof: FinalCommitProof };
const fence = await NativePromotionFence.acquire(spec.binary, spec.job.target.repoIdentity, spec.deployment, { jobId: spec.job.jobId, attempt: spec.job.attempt, deploymentId: spec.job.target.deploymentId });
try {
  const source = new SelfEditSourceGit(spec.deployment);
  const sourceIntentId = await source.prepare(spec.job, spec.proof, fence);
  // Disposable fault only: keep the original index deny-delete pinned while checkout is interrupted.
  await fence.pinFile(join(spec.job.target.baseCheckout, ".git", "index"));
  publishSwapFile(spec.ready, JSON.stringify({ sourceIntentId, lease: fence.receipt }));
  const lines = createInterface({ input: process.stdin });
  const next = await lines[Symbol.asyncIterator]().next();
  if (next.done) throw new Error("fixture source handoff missing");
  await source.execute(sourceIntentId, JSON.parse(next.value) as SelfEditJob, fence);
  writeFileSync(spec.done, "completed");
  lines.close();
} catch { process.exitCode = 1; }
finally { await fence.release(); }
