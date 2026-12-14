import { createHash } from "node:crypto";
import { closeSync, constants, existsSync, fstatSync, fsyncSync, openSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { z } from "zod";
import { AiPermissionSettingsSchema, AiToolAccessSchema, aiPermissionSettingsInherited, aiToolAccessRank, type AiPermissionSettings, type AiToolAccess } from "@agent-harness/agent/Permissions";
import { AiCallerKind, jsonCopy, type SelfEditParentPolicyPin } from "@agent-harness/core";
import { noLinks, trustedSecretFiles } from "./SecretFiles";

export function selfEditParentRef(jobId: string, startAttempt: number): string {
  if (!jobId.trim() || !Number.isSafeInteger(startAttempt) || startAttempt < 1) throw new Error("Invalid self-edit parent identity");
  return `selfedit:${jobId}:${startAttempt}`;
}
const text = z.string().min(1);
const scopeSchema = z.strictObject({ jobId: text, callerId: text, callerKind: z.enum(AiCallerKind), sessionId: text, parentTurnId: text, startAttempt: z.number().int().positive().max(Number.MAX_SAFE_INTEGER) });
const policySchema = z.strictObject({ version: z.literal(1), scope: scopeSchema, permissions: AiPermissionSettingsSchema, autoApprove: AiToolAccessSchema.nullable() });
const sealedSchema = z.strictObject({ policy: policySchema, sha256: z.string().regex(/^[a-f0-9]{64}$/) });
type Scope = z.infer<typeof scopeSchema>;
type Policy = z.infer<typeof policySchema>;
const digest = (policy: Policy) => createHash("sha256").update(JSON.stringify(policy)).digest("hex");


/** Immutable effect receipt, not job state: retries retain the first actual invocation's permission ceiling. */
export class SelfEditParentPolicy {
  private constructor(private readonly path: string, private readonly policy: Policy, private readonly seal: string) {}
  static async open(input: {
    readonly directory: string; readonly scope: Scope; readonly permissions: AiPermissionSettings; readonly autoApprove: AiToolAccess | null;
    readonly safe: (text: string) => boolean;
    readonly reserve: () => Promise<() => Promise<void>>;
    /** Read canonical capture state after acquiring the reservation, never from a pre-reservation snapshot. */
    readonly readPin: () => Promise<SelfEditParentPolicyPin | null>;
    /** Commit the canonical capture fact before the first successful open returns. */
    readonly capture: (pin: SelfEditParentPolicyPin) => Promise<void>;
    readonly verifyOriginal: (scope: Scope) => Promise<void>;
  }): Promise<SelfEditParentPolicy> {
    const release = await input.reserve();
    try {
      const expected = await input.readPin();
      noLinks(input.directory);
      await trustedSecretFiles.restrictDirectory(input.directory);
      const path = join(input.directory, "parent-policy.json");
      if (!existsSync(path)) {
        if (expected !== null) throw new Error("Original parent policy is unavailable");
        await input.verifyOriginal(input.scope);
        const policy = policySchema.parse({ version: 1, scope: input.scope, permissions: input.permissions, autoApprove: input.autoApprove });
        if (!input.safe(JSON.stringify(policy)) || !isDeepStrictEqual(policy.permissions, jsonCopy(input.permissions))) throw new Error("Unsafe parent policy");
        const json = JSON.stringify({ policy, sha256: digest(policy) });
        if (Buffer.byteLength(json) > 128 * 1024) throw new Error("Parent policy is too large");
        const file = openSync(path, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW, 0o600);
        try { writeFileSync(file, json); fsyncSync(file); } finally { closeSync(file); }
      }
      const sealed = SelfEditParentPolicy.read(path);
      await trustedSecretFiles.verify(path, path);
      if (SelfEditParentPolicy.read(path).sha256 !== sealed.sha256) throw new Error("Parent policy changed during verification");
      if (sealed.policy.scope.jobId !== input.scope.jobId || sealed.policy.scope.callerId !== input.scope.callerId || sealed.policy.scope.callerKind !== input.scope.callerKind || sealed.policy.scope.sessionId !== input.scope.sessionId || sealed.policy.scope.startAttempt > input.scope.startAttempt || !input.safe(JSON.stringify(sealed.policy))) throw new Error("Parent policy scope differs");
      await input.verifyOriginal(sealed.policy.scope);
      const pin = { parentTurnId: sealed.policy.scope.parentTurnId, startAttempt: sealed.policy.scope.startAttempt, policyDigest: sealed.sha256 };
      if (expected !== null && !isDeepStrictEqual(pin, expected)) throw new Error("Canonical parent policy differs");
      if (expected === null) {
        await input.capture(pin);
        if (!isDeepStrictEqual(await input.readPin(), pin)) throw new Error("Parent policy capture was not committed");
      }
      if (SelfEditParentPolicy.read(path).sha256 !== pin.policyDigest) throw new Error("Parent policy changed during capture");
      return new SelfEditParentPolicy(path, sealed.policy, sealed.sha256);
    } catch { throw new Error("Original parent policy receipt is missing, invalid or altered"); }
    finally { await release(); }
  }
  private static read(path: string) {
    noLinks(path);
    const file = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW);
    try {
      const stat = fstatSync(file);
      if (!stat.isFile() || stat.nlink !== 1 || stat.size > 128 * 1024 || (process.platform !== "win32" && (stat.mode & 0o777) !== 0o600)) throw new Error("Unsafe policy file");
      const sealed = sealedSchema.parse(JSON.parse(readFileSync(file, "utf8")));
      if (digest(sealed.policy) !== sealed.sha256) throw new Error("Policy seal differs");
      return sealed;
    } finally { closeSync(file); }
  }
  assert(): void {
    try { if (SelfEditParentPolicy.read(this.path).sha256 !== this.seal) throw new Error("Policy changed"); }
    catch { throw new Error("Original parent policy receipt is missing, invalid or altered"); }
  }
  static async verifyCaptured(directory: string, job: { readonly jobId: string; readonly callerId: string; readonly callerKind: AiCallerKind; readonly sessionId: string }, pin: SelfEditParentPolicyPin): Promise<void> {
    const path = join(directory, "parent-policy.json"), sealed = SelfEditParentPolicy.read(path);
    await trustedSecretFiles.verify(path, path);
    const scope = sealed.policy.scope;
    if (SelfEditParentPolicy.read(path).sha256 !== sealed.sha256 || sealed.sha256 !== pin.policyDigest || scope.parentTurnId !== pin.parentTurnId || scope.startAttempt !== pin.startAttempt || scope.jobId !== job.jobId || scope.callerId !== job.callerId || scope.callerKind !== job.callerKind || scope.sessionId !== job.sessionId) throw new Error("Canonical parent policy receipt differs");
  }
  assertSafe(safe: (text: string) => boolean): void {
    this.assert();
    if (!safe(JSON.stringify(this.policy))) throw new Error("Unsafe parent policy");
  }
  grant(current: AiPermissionSettings): AiPermissionSettings {
    this.assert();
    return aiPermissionSettingsInherited(this.policy.permissions, current);
  }
  autoApprove(current: AiToolAccess | null): AiToolAccess | null {
    this.assert();
    const original = this.policy.autoApprove;
    return original === null || current === null ? null : aiToolAccessRank(original) <= aiToolAccessRank(current) ? original : current;
  }
}
