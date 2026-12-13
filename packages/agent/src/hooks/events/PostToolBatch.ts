import { z } from "zod";

import { HookCapability, HookGroup, HookStatus } from "../Descriptor";
import type { HookEventDescriptor } from "../Descriptor";
import { HookEvent } from "../Names";
import { hookPayload } from "../Payload";

/**
 * Every call of one batch has settled, before the next model call.
 *
 * Fired by `run tools` once, when every call has settled (not when a cancel stopped the batch). `blocked` counts the calls a
 * hook or a permission refused, `failed` the others that failed.
 */
export const PostToolBatchPayloadSchema = hookPayload(HookEvent.PostToolBatch, {
  step: z.number().int(),
  call_count: z.number().int().min(1),
  tool_names: z.array(z.string()),
  failed: z.number().int().min(0),
  blocked: z.number().int().min(0),
  calls: z.array(z.strictObject({ tool_name: z.string(), tool_use_id: z.string(), state: z.string() })),
});
export type PostToolBatchPayload = z.infer<typeof PostToolBatchPayloadSchema>;

export const PostToolBatch = {
  name: HookEvent.PostToolBatch,
  group: HookGroup.ToolCalls,
  capability: HookCapability.Observe,
  status: HookStatus.Emitted,
  source: { kinds: [], place: "default/nodes/RunTools.ts: one event per batch, once every call has settled and before the next model call" },
  matcherField: null,
  modifies: { input: null, output: null },
  schema: PostToolBatchPayloadSchema,
} as const satisfies HookEventDescriptor;
