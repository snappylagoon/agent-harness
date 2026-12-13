import { z } from "zod";

import { HookCapability, HookGroup, HookStatus } from "../Descriptor";
import type { HookEventDescriptor } from "../Descriptor";
import { HookEvent } from "../Names";
import { hookPayload } from "../Payload";

/**
 * The summarize node decided to compact and is about to make its summary call (never on a skipped pass). `reason` is why:
 * `over_ratio` (the threshold came from `overRatio` of the model's window), `over_limit` (from the fixed `over`) or `always`
 * (no threshold). `scope` is `turns` (earlier turns) or `tool_loop` (the middle of the turn in flight); `address` is the model
 * that will write the summary. A later widening may make it a gate (add instructions, or block).
 */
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
  source: { kinds: [], place: "default/nodes/Summarize.ts: before the node makes its summary call" },
  matcherField: "scope",
  modifies: { input: null, output: null },
  schema: PreCompactPayloadSchema,
} as const satisfies HookEventDescriptor;
