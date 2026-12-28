import { z } from "zod";

import { HookCapability, HookGroup, HookStatus } from "../Descriptor";
import type { HookEventDescriptor } from "../Descriptor";
import { HookEvent } from "../Names";
import { hookPayload } from "../Payload";

export const PreCompactPayloadSchema = hookPayload(HookEvent.PreCompact, {
  node: z.string(),
  reason: z.enum(["over_ratio", "over_limit", "always"]),
  scope: z.enum(["turns", "tool_loop"]),
  estimated_tokens: z.number().int().min(0),
  limit: z.number().int().min(0).nullable(),
  covers: z.number().int().min(1),
  kept: z.number().int().min(0),
  address: z.string(),
});
export type PreCompactPayload = z.infer<typeof PreCompactPayloadSchema>;

export const PreCompact = {
  name: HookEvent.PreCompact,
  group: HookGroup.ContextAndMemory,
  capability: HookCapability.Observe,
  status: HookStatus.Emitted,
  source: { kinds: [], place: "default/nodes/Compact.ts: before the pass makes its first model call" },
  matcherField: "scope",
  modifies: { input: null, output: null },
  schema: PreCompactPayloadSchema,
} as const satisfies HookEventDescriptor;
