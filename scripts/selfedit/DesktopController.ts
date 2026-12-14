/** Private installed bootstrap controller. Job promotion is composed separately through Source and the canonical job owner. */
import { z } from "zod";
import { dirname, isAbsolute, relative, resolve } from "node:path";
import { statSync } from "node:fs";
import { isDeepStrictEqual } from "node:util";
import { NativeManagedOwner } from "./ManagedOwner";
import { canonicalSelfEditPath } from "./Lock";
import { swapDigest } from "./SwapFiles";
import { selfEditProcessIdentity } from "@agent-harness/sessions/selfedit/Process";
import type { ManagedDesktopOffer } from "@agent-harness/app/sidecar/Managed";
import { selfEditDeploymentId } from "@agent-harness/core";

const text = z.string().min(1).max(32768), digest = z.string().regex(/^[a-f0-9]{64}$/);
const positive = z.number().int().positive().safe();
const processIdentity = z.strictObject({ pid: positive, createdAt: z.string().regex(/^[0-9]{1,24}$/) });
const asset = z.strictObject({ path: text, digest, bytes: z.number().int().nonnegative().max(64 * 1024 * 1024) });
const script = z.strictObject({ program: text, programDigest: digest, script: text, scriptDigest: digest, assets: z.array(asset).max(32) });
const resource = z.strictObject({ pipeName: z.string().regex(/^[A-Za-z0-9-]{1,100}$/), owner: processIdentity,
  sourceRoot: text, deploymentRoot: text, sourceFileId: z.string().regex(/^[a-f0-9]{48}$/), deploymentFileId: z.string().regex(/^[a-f0-9]{48}$/), sourceGeneration: positive, generation: positive,
  sourceDirectoryFileId: z.string().regex(/^[a-f0-9]{48}$/), deploymentDirectoryFileId: z.string().regex(/^[a-f0-9]{48}$/), deploymentId: text,
}).refine(value => { try { return value.deploymentId === selfEditDeploymentId(value.deploymentDirectoryFileId); } catch { return false; } });
const previous = z.strictObject({ launchId: text, connectionRef: text, process: processIdentity, generation: positive, credentialRef: text, artifactDigest: digest, buildId: text });
const controller = z.strictObject({ launchId: text, process: processIdentity, generation: positive });
export const desktopControllerRecordSchema = z.strictObject({ version: z.literal(1), tier: z.literal("trusted_bun_script"), clientTier: z.literal("desktop"),
  helper: z.strictObject({ program: text, digest }), driver: script, engine: script, resource,
  stage: z.discriminatedUnion("kind", [z.strictObject({ kind: z.literal("prepared") }), z.strictObject({ kind: z.literal("bootstrapped"), previous, controller })]) });
export type DesktopControllerRecord = z.infer<typeof desktopControllerRecordSchema>;

const same = isDeepStrictEqual;
async function assertRegisteredDirectories(owner: NativeManagedOwner, expected: DesktopControllerRecord["resource"], signal: AbortSignal): Promise<void> {
  const actual = await owner.registeredDirectories(signal);
  if (canonicalSelfEditPath(actual.sourceRoot) !== canonicalSelfEditPath(expected.sourceRoot) || canonicalSelfEditPath(actual.deploymentRoot) !== canonicalSelfEditPath(expected.deploymentRoot) ||
    actual.sourceDirectoryFileId !== expected.sourceDirectoryFileId || actual.deploymentDirectoryFileId !== expected.deploymentDirectoryFileId || actual.deploymentId !== expected.deploymentId) throw new Error("desktop_directory_identity_invalid");
}
function artifactPaths(record: DesktopControllerRecord): readonly { path: string; digest: string; bytes?: number }[] {
  const found = [{ path: record.helper.program, digest: record.helper.digest }];
  const paths: { path: string; digest: string; bytes?: number }[] = found;
  for (const script of [record.driver, record.engine]) {
    paths.push({ path: script.program, digest: script.programDigest }, { path: script.script, digest: script.scriptDigest });
    const root = canonicalSelfEditPath(dirname(script.script)), names = new Set<string>();
    for (const asset of script.assets) {
      const path = resolve(root, asset.path), name = relative(root, path);
      if (isAbsolute(asset.path) || !name || name.startsWith("..") || isAbsolute(name) || names.has(name.toLowerCase())) throw new Error("desktop_asset_scope_invalid");
      names.add(name.toLowerCase()); paths.push({ ...asset, path });
    }
  }
  return paths;
}
/** Hash after native PIN as well: mutation between our read and the retained kernel handle cannot pass. */
export async function attachDesktopController(input: unknown, signal: AbortSignal): Promise<{ record: DesktopControllerRecord; owner: NativeManagedOwner; process: { pid: number; createdAt: string } }> {
  const record = desktopControllerRecordSchema.parse(input);
  if (record.stage.kind !== "prepared" || canonicalSelfEditPath(process.execPath) !== canonicalSelfEditPath(record.driver.program) || canonicalSelfEditPath(process.argv[1]!) !== canonicalSelfEditPath(record.driver.script)) throw new Error("desktop_driver_identity_invalid");
  const cwd = canonicalSelfEditPath(process.cwd()), deployment = canonicalSelfEditPath(record.resource.deploymentRoot), inside = relative(deployment, cwd);
  if (inside.startsWith("..") || isAbsolute(inside)) throw new Error("desktop_driver_directory_invalid");
  const artifacts = artifactPaths(record);
  // The trusted native installer already retains these inputs. Refuse a damaged registration before invoking its helper.
  for (const artifact of artifacts) if (artifact.bytes !== undefined && statSync(artifact.path).size !== artifact.bytes || swapDigest(artifact.path) !== artifact.digest) throw new Error("desktop_artifact_digest_invalid");
  const owner = new NativeManagedOwner({ binary: record.helper.program, pipeName: record.resource.pipeName, privateWorkingDirectory: cwd,
    lease: { owner: record.resource.owner, sourceGeneration: record.resource.sourceGeneration, generation: record.resource.generation },
    credential: async () => { throw new Error("bootstrap_driver_has_no_credential_authority"); } });
  const roots = await owner.roots(signal);
  if (canonicalSelfEditPath(roots.sourceRoot) !== canonicalSelfEditPath(record.resource.sourceRoot) || canonicalSelfEditPath(roots.deploymentRoot) !== deployment || roots.sourceFileId !== record.resource.sourceFileId || roots.deploymentFileId !== record.resource.deploymentFileId ||
    !same(await owner.currentLease(signal), { owner: record.resource.owner, sourceGeneration: record.resource.sourceGeneration, generation: record.resource.generation })) throw new Error("desktop_resource_identity_invalid");
  await assertRegisteredDirectories(owner, record.resource, signal);
  for (const artifact of artifacts) {
    if (artifact.bytes !== undefined && statSync(artifact.path).size !== artifact.bytes || swapDigest(artifact.path) !== artifact.digest) throw new Error("desktop_artifact_digest_invalid");
    await owner.pin(artifact.path, signal);
    if (swapDigest(artifact.path) !== artifact.digest) throw new Error("desktop_artifact_changed");
  }
  const actual = selfEditProcessIdentity();
  return { record, owner, process: { pid: actual.processId, createdAt: actual.creationTime } };
}

export async function verifyDesktopBootstrap(attached: Awaited<ReturnType<typeof attachDesktopController>>, input: unknown, signal: AbortSignal): Promise<{ record: DesktopControllerRecord & { stage: Extract<DesktopControllerRecord["stage"], { kind: "bootstrapped" }> }; offer: ManagedDesktopOffer }> {
  const record = desktopControllerRecordSchema.parse(input), expected = attached.record;
  if (record.stage.kind !== "bootstrapped" || !same({ ...record, stage: expected.stage }, expected) || !same(record.stage.controller.process, attached.process) || record.stage.previous.artifactDigest !== record.engine.scriptDigest) throw new Error("desktop_bootstrap_identity_invalid");
  if (!same(await attached.owner.currentLease(signal), { owner: record.resource.owner, sourceGeneration: record.resource.sourceGeneration, generation: record.resource.generation })) throw new Error("desktop_resource_identity_invalid");
  await assertRegisteredDirectories(attached.owner, record.resource, signal);
  const custody = await attached.owner.observeController(record.stage.controller.launchId, signal);
  const engine = await attached.owner.queryLaunch(record.stage.previous.launchId, signal);
  if (custody.kind !== "running" || !same(custody.process, attached.process) || custody.generation !== record.stage.controller.generation || !same(engine.process, record.stage.previous.process) || engine.generation !== record.stage.previous.generation) throw new Error("desktop_bootstrap_custody_invalid");
  const offer: ManagedDesktopOffer = { version: 1, clientTier: "desktop", owner: record.resource.owner, sourceGeneration: record.resource.sourceGeneration,
    leaseGeneration: record.resource.generation, connectionRef: record.stage.previous.connectionRef, generation: engine.generation, process: engine.process,
    artifactDigest: record.stage.previous.artifactDigest, buildId: record.stage.previous.buildId, context: { kind: "bootstrap" } };
  return { record: record as DesktopControllerRecord & { stage: Extract<DesktopControllerRecord["stage"], { kind: "bootstrapped" }> }, offer };
}

/** Bootstrap has no job/session to complete. Its actual desktop transport ACK is its admission prerequisite. */
export async function releaseDesktopBootstrap(owner: NativeManagedOwner, bootstrapped: Awaited<ReturnType<typeof verifyDesktopBootstrap>>, signal: AbortSignal): Promise<void> {
  await owner.assertDesktopAck(bootstrapped.offer, signal);
  const previous = bootstrapped.record.stage.previous;
  const state = await owner.control(previous.launchId, { request_id: "bootstrap-observe", receipt_id: previous.connectionRef,
    generation: previous.generation, deadline: Date.now() + 10000, kind: "observe" }, signal);
  if (!state.ok || state.kind !== "observe" || state.data.phase !== "probation" || state.data.accepted_user_writes || state.data.build_id !== previous.buildId) throw new Error("desktop_bootstrap_probation_invalid");
  const result = await owner.control(previous.launchId, { request_id: "bootstrap-release", receipt_id: previous.connectionRef, generation: previous.generation,
    deadline: Date.now() + 10000, kind: "release" }, signal);
  if (!result.ok || result.kind !== "release") throw new Error("desktop_bootstrap_release_unconfirmed");
}
