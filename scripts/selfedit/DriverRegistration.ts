import { z } from "zod";
import { sourceWorkerFileReferenceSchema } from "./WorkerConfiguration";

export const SelfEditDriverExecutionKind = { BootstrapOnly: "bootstrap_only", SelfEdit: "self_edit" } as const;
export const selfEditDriverExecutionSchema = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal(SelfEditDriverExecutionKind.BootstrapOnly) }),
  z.strictObject({ kind: z.literal(SelfEditDriverExecutionKind.SelfEdit),
    configuration: sourceWorkerFileReferenceSchema,
    sourceWorker: sourceWorkerFileReferenceSchema,
    runtimeWorker: sourceWorkerFileReferenceSchema,
    storageWorker: sourceWorkerFileReferenceSchema }),
]);
export type SelfEditDriverExecution = z.infer<typeof selfEditDriverExecutionSchema>;
