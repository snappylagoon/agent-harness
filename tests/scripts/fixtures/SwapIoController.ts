import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { NativePromotionFence } from "../../../scripts/selfedit/Lock";
import { SelfEditSwapIoProcess } from "../../../scripts/selfedit/SwapIoProcess";
import { swapDigest } from "../../../scripts/selfedit/SwapFiles";
const spec = JSON.parse(readFileSync(process.argv[2]!, "utf8")) as { binary: string; common: string; deployment: string; command: string };
const fence = await NativePromotionFence.acquire(spec.binary, spec.common, spec.deployment, { jobId: "job", attempt: 1, deploymentId: "fixture" });
writeFileSync(join(spec.common, "lease.json"), JSON.stringify(fence.receipt));
const environment: Record<string, string> = {};
for (const name of ["PATH", "SystemRoot", "TEMP", "TMP"]) if (process.env[name] !== undefined) environment[name] = process.env[name]!;
const io = new SelfEditSwapIoProcess(fence, "session", spec.deployment, environment);
await io.pin(spec.command, swapDigest(spec.command));
try { await io.run(process.execPath, ["--no-env-file", spec.command], AbortSignal.timeout(20000), 15000); }
finally { await fence.release(); }
