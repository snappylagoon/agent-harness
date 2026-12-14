/** Serializable artifact contracts; native registration can consume them without loading workflow implementation. */
import { z } from "zod";

const digest = z.string().regex(/^[a-f0-9]{64}$/);
const path = z.string().min(1).max(2048).regex(/^[^\x00-\x1f\x7f]+$/);
export const SwapArtifactKind = { Compiled: "compiled", TrustedBunScript: "trusted_bun_script" } as const;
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
