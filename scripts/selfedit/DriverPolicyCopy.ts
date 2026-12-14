/** Trusted Driver step: byte-copy the pinned registered policy into the job root. The registered configuration is never rewritten. */
import { createHash, randomUUID } from "node:crypto";
import { closeSync, fsyncSync, linkSync, lstatSync, openSync, readFileSync, unlinkSync, writeFileSync } from "node:fs";
import { dirname, isAbsolute, join, relative, resolve } from "node:path";
import { assertSwapDirectory, assertSwapFile, swapDigest } from "./SwapFiles";
import { sourceWorkerFileReferenceSchema } from "./WorkerConfiguration";

type Reference = { path: string; digest: string };
/** Returns the private per-job reference for the Source envelope `policy` field; refuses on any digest or scope difference, with no fallback. */
export function copyDriverPolicy(input: { registered: Reference; jobRoot: string; name?: string }): Reference {
  try {
    const registered = sourceWorkerFileReferenceSchema.parse(input.registered), jobRoot = resolve(input.jobRoot);
    const destination = resolve(join(jobRoot, input.name ?? "policy.json")), rel = relative(jobRoot, destination);
    if (!isAbsolute(jobRoot) || !rel || rel.startsWith("..") || isAbsolute(rel)) throw new Error();
    if (swapDigest(registered.path) !== registered.digest) throw new Error();
    const bytes = readFileSync(registered.path);
    if (createHash("sha256").update(bytes).digest("hex") !== registered.digest) throw new Error();
    assertSwapDirectory(dirname(destination)); assertSwapFile(destination);
    try { lstatSync(destination); throw new Error(); } catch (error) { if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error; }
    const temporary = `${destination}.${randomUUID()}.partial`, fd = openSync(temporary, "wx", 0o600);
    try { writeFileSync(fd, bytes); fsyncSync(fd); } finally { closeSync(fd); }
    try { linkSync(temporary, destination); } finally { unlinkSync(temporary); }
    if (swapDigest(destination) !== registered.digest) throw new Error();
    return { path: destination, digest: registered.digest };
  } catch { throw new Error("driver_policy_copy_refused"); }
}
