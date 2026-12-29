import { z } from "zod";

import { HookCapability, HookGroup, HookStatus } from "../Descriptor";
import type { HookEventDescriptor } from "../Descriptor";
import { HookEvent } from "../Names";
import { hookPayload } from "../Payload";

const COMPACTION_SHAPE = {
  scope: z.enum(["turns", "tool_loop"]),
  summary_message_id: z.string(),
  covers: z.number().int().min(1),
  kept_messages: z.array(z.string()),
  skipped_messages: z.array(z.string()),
  tokens: z.number().int().min(0),
  target_tokens: z.number().int().min(0),
  over_budget: z.boolean(),
  estimated_tokens_before: z.number().int().min(0),
  estimated_tokens_after: z.number().int().min(0),
  address: z.string(),
  limit: z.number().int().min(0).nullable(),
};
export const PostCompactPayloadSchema = hookPayload(HookEvent.PostCompact, { node: z.string(), ...COMPACTION_SHAPE });
export type PostCompactPayload = z.infer<typeof PostCompactPayloadSchema>;

export const PostCompact = {
  name: HookEvent.PostCompact,
  group: HookGroup.ContextAndMemory,
  capability: HookCapability.Observe,
  status: HookStatus.Emitted,
  source: { kinds: [], place: "default/nodes/Compact.ts: after the pass made a compact block" },
  matcherField: "scope",
  modifies: { input: null, output: null },
  schema: PostCompactPayloadSchema,
} as const satisfies HookEventDescriptor;
