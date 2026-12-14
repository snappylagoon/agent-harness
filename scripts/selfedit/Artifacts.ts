/** Exact private build closure shared by proof, activation and the explicit trusted-script builder. */
import { readFileSync, realpathSync, statSync } from "node:fs";
import { dirname, isAbsolute, relative, resolve } from "node:path";
import { assertSwapFile, swapDigest } from "./SwapFiles";

import { SelfEditArtifactKind, scriptBundleManifestSchema, selfEditArtifactSchema } from "./ArtifactContract";
import type { ScriptBundleManifest, SelfEditArtifact } from "./ArtifactContract";
export { SwapArtifactKind, SelfEditArtifactKind, scriptBundleFileSchema, scriptBundleManifestSchema, selfEditArtifactSchema } from "./ArtifactContract";
export type { ScriptBundleManifest, SelfEditArtifact } from "./ArtifactContract";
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
