/** Disposable source-effect preparation inside an actual minimal-environment native process. */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { NativePromotionFence } from "../../../scripts/selfedit/Lock";
import { SelfEditSourceGit } from "../../../scripts/selfedit/SourceGit";
import type { SelfEditJob } from "@agent-harness/core";
import type { FinalCommitProof } from "../../../scripts/selfedit/Integrate";
const spec = JSON.parse(readFileSync(process.argv[2]!, "utf8")) as { binary: string; deployment: string; gitPath: string; gitProgram: string; job: SelfEditJob; proof: FinalCommitProof };
// Reproduce a cached miss before the installed worker supplies its reviewed Git-only path.
Bun.which("git"); process.env["PATH"] = spec.gitPath;
const fence = await NativePromotionFence.acquire(spec.binary, spec.job.target.repoIdentity, spec.deployment,
  { jobId: spec.job.jobId, attempt: spec.job.attempt, deploymentId: spec.job.target.deploymentId });
try {
  const source = new SelfEditSourceGit(spec.deployment), sourceIntentId = await source.prepare(spec.job, spec.proof, fence);
  const scope = JSON.parse(readFileSync(join(spec.deployment, "source-effects", `${sourceIntentId}.source.json`), "utf8"));
  await source.abandon(sourceIntentId, fence);
  console.log(JSON.stringify({ exactGit: scope.executable.toLowerCase() === spec.gitProgram.toLowerCase(), abandoned: true }));
} finally { await fence.release(); }
