import { createHash } from "node:crypto";
import { closeSync, constants, fstatSync, fsyncSync, mkdirSync, openSync, readFileSync, writeFileSync, existsSync } from "node:fs";
import { isAbsolute, join } from "node:path";
import { z } from "zod";
import { SelfEditExecutionMode } from "@agent-harness/core";
import type { CapturedPreparation } from "./Prepare";
import { noLinks, trustedSecretFiles } from "./SecretFiles";

const name = z.string().regex(/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,100}$/);
const captureSchema = z.strictObject({ jobId: name, projectId: z.string().min(1), repoName: name, baseCheckout: z.string().min(1), baseRef: z.string().startsWith("refs/heads/"), workspacesRoot: z.string().min(1), envSource: z.string().min(1), permittedCredentialNames: z.array(z.string().regex(/^[A-Z_][A-Z0-9_]*$/)).min(1), sameUserExposureAccepted: z.literal(true), syncedExposureAccepted: z.boolean(), executionMode: z.enum(SelfEditExecutionMode), repoIdentity: z.string().min(1), capturedBaseSha: z.string().regex(/^[a-f0-9]{40,64}$/) });
const schema = z.strictObject({ version: z.literal(1), capture: captureSchema, sha256: z.string().regex(/^[a-f0-9]{64}$/) });
const digest = (capture: CapturedPreparation) => createHash("sha256").update(JSON.stringify(capture)).digest("hex");

/** Private immutable path/name metadata. Native serialization belongs to the calling job owner. */
export class SelfEditCaptureStore {
  constructor(private readonly root: string) { if (!isAbsolute(root)) throw new Error("Private capture root must be absolute"); }
  async write(input: CapturedPreparation): Promise<void> {
    const capture = captureSchema.parse(input);
    noLinks(this.root);
    await trustedSecretFiles.restrictDirectory(this.root);
    const directory = join(this.root, name.parse(capture.jobId));
    if (!existsSync(directory)) mkdirSync(directory, { mode: 0o700 });
    await trustedSecretFiles.restrictDirectory(directory);
    const path = join(directory, "capture.json");
    const fd = openSync(path, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW, 0o600);
    try { writeFileSync(fd, JSON.stringify({ version: 1, capture, sha256: digest(capture) })); fsyncSync(fd); }
    finally { closeSync(fd); }
    await trustedSecretFiles.verify(path, path);
  }
  async load(jobId: string): Promise<CapturedPreparation> {
    const path = join(this.root, name.parse(jobId), "capture.json");
    try {
      noLinks(path);
      await trustedSecretFiles.verify(path, path);
      const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW);
      try {
        const stat = fstatSync(fd);
        if (!stat.isFile() || stat.nlink !== 1 || stat.size > 128 * 1024 || (process.platform !== "win32" && (stat.mode & 0o777) !== 0o600)) throw new Error("Unsafe capture metadata");
        const saved = schema.parse(JSON.parse(readFileSync(fd, "utf8")));
        if (saved.capture.jobId !== jobId || digest(saved.capture) !== saved.sha256) throw new Error("Capture metadata differs");
        return saved.capture;
      } finally { closeSync(fd); }
    } catch { throw new Error("Original preparation capture is missing or invalid"); }
  }
}
