/** Private installation metadata only. Reading this schema does not boot a Host or grant execution. */
import { z } from "zod";
import { SelfEditArtifactKind } from "./ArtifactContract";

const text = z.string().min(1).max(2048).regex(/^[^\x00-\x1f\x7f]+$/), digest = z.string().regex(/^[a-f0-9]{64}$/);
export const sourceWorkerFileReferenceSchema = z.strictObject({ path: text, digest });
const credentialName = z.string().regex(/^[A-Z_][A-Z0-9_]*$/);
export const sourceWorkerConfigSchema = z.strictObject({ version: z.literal(1), hostOptions: z.record(z.string(), z.unknown()), storageUrl: text,
  git: z.strictObject({ program: text, digest }), source: z.strictObject({ repoName: z.string().regex(/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,100}$/), builder: text, reviewer: text,
    artifactKind: z.enum(SelfEditArtifactKind), artifactRelativePath: text, permittedCredentialNames: z.array(credentialName).min(1).max(64),
    credentialNames: z.record(digest, z.array(credentialName).max(64)), sameUserExposureAccepted: z.literal(true), syncedExposureAccepted: z.boolean(), policy: sourceWorkerFileReferenceSchema }) });
export type SourceWorkerConfig = z.infer<typeof sourceWorkerConfigSchema>;
