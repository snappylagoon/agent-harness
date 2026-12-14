/** Exact private build closure shared by proof, activation and the explicit trusted-script builder. */
import { z } from "zod";
import { readFileSync, realpathSync, statSync } from "node:fs";
import { dirname, isAbsolute, relative, resolve } from "node:path";
import { assertSwapFile, swapDigest } from "./SwapFiles";

const digest = z.string().regex(/^[a-f0-9]{64}$/);
export const SwapArtifactKind = { Compiled: "compiled", TrustedBunScript: "trusted_bun_script" } as const;
const path = z.string().min(1).max(2048).regex(/^[^\x00-\x1f\x7f]+$/);
export const scriptBundleFileSchema = z.strictObject({ path, digest, bytes: z.number().int().nonnegative().max(64 * 1024 * 1024) });
export const scriptBundleManifestSchema = z.strictObject({ version: z.literal(1), tier: z.literal(SwapArtifactKind.TrustedBunScript), buildId: z.string().regex(/^[A-Za-z0-9_.:-]{1,128}$/),
  runtime: z.strictObject({ program: path, digest }), entry: scriptBundleFileSchema, assets: z.array(scriptBundleFileSchema).max(32) });
export type ScriptBundleManifest = z.infer<typeof scriptBundleManifestSchema>;
export const SelfEditArtifactKind = { File: "file", BunScriptBundle: "bun_script_bundle" } as const;
export const selfEditArtifactSchema = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal(SelfEditArtifactKind.File), path }),
  z.strictObject({ kind: z.literal(SelfEditArtifactKind.BunScriptBundle), path }),
]);
export type SelfEditArtifact = z.infer<typeof selfEditArtifactSchema>;
/** Relative names remain intact when the whole immutable directory is placed under a manifest digest. */
export function scriptBundleFiles(manifestPath: string): { manifest: ScriptBundleManifest; entryPath: string; files: readonly { path: string; digest: string }[] } {
  assertSwapFile(manifestPath);
  if (statSync(manifestPath).size > 128 * 1024) throw new Error("script_manifest_too_large");
  const manifest = scriptBundleManifestSchema.parse(JSON.parse(readFileSync(manifestPath, "utf8"))), root = dirname(resolve(manifestPath));
  const names = new Set<string>([resolve(manifestPath).toLowerCase()]);
  const files = [manifest.entry, ...manifest.assets].map(file => {
    const path = resolve(root, file.path), name = relative(root, path);
    if (isAbsolute(file.path) || !name || name.startsWith("..") || isAbsolute(name) || names.has(path.toLowerCase())) throw new Error("script_asset_scope_invalid");
    names.add(path.toLowerCase()); assertSwapFile(path);
    if (statSync(path).size !== file.bytes || swapDigest(path) !== file.digest) throw new Error("script_asset_digest_invalid");
    return { path, digest: file.digest };
  });
  assertSwapFile(manifest.runtime.program);
  const normalize = (path: string) => process.platform === "win32" ? realpathSync(path).toLowerCase() : realpathSync(path);
  if (normalize(manifest.runtime.program) !== normalize(process.execPath)) throw new Error("script_runtime_not_registered_controller");
  if (swapDigest(manifest.runtime.program) !== manifest.runtime.digest) throw new Error("script_runtime_digest_invalid");
  return { manifest, entryPath: files[0]!.path, files: [{ path: manifestPath, digest: swapDigest(manifestPath) }, ...files, { path: manifest.runtime.program, digest: manifest.runtime.digest }] };
}
export function selfEditArtifactFiles(input: SelfEditArtifact): readonly { path: string; digest: string }[] {
  const artifact = selfEditArtifactSchema.parse(input);
  return artifact.kind === SelfEditArtifactKind.BunScriptBundle ? scriptBundleFiles(artifact.path).files : [{ path: artifact.path, digest: swapDigest(artifact.path) }];
}
export function selfEditArtifactDigest(input: SelfEditArtifact): string { return selfEditArtifactFiles(input)[0]!.digest; }
