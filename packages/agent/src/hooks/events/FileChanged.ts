import { z } from "zod";

import { HookCapability, HookGroup, HookStatus } from "../Descriptor";
import type { HookEventDescriptor } from "../Descriptor";
import { HookEvent } from "../Names";
import { hookPayload } from "../Payload";

export const FileChangedPayloadSchema = hookPayload(HookEvent.FileChanged, {
  change: z.enum(["attached", "deleted", "ingested", "ingest_failed", "ingest_unsupported"]),
  file_id: z.string().min(1),
  name: z.string(),
  media_type: z.string().nullable(),
  bytes: z.number().int().nonnegative(),
  sha256_prefix: z.string().max(12),
  unit_count: z.number().int().nonnegative().nullable(),
});
export type FileChangedPayload = z.infer<typeof FileChangedPayloadSchema>;

export const FileChanged = {
  name: HookEvent.FileChanged,
  group: HookGroup.Environment,
  capability: HookCapability.Observe,
  status: HookStatus.Emitted,
  source: {
    kinds: [],
    place:
      "sessions files services (attachFile, deleteSessionFile, the extraction job): attached, deleted, ingested, ingest_failed, ingest_unsupported. A watch of a workspace file on disk is not in scope: reserved for CLI harness adapters",
  },
  matcherField: "change",
  modifies: { input: null, output: null },
  schema: FileChangedPayloadSchema,
} as const satisfies HookEventDescriptor;
