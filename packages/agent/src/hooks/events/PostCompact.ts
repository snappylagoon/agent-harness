import { z } from "zod";

import { OPERATIONS } from "@agent-harness/core";
import { AiAgentEventKind } from "../../events/Kinds";
import { HookCapability, HookGroup, HookStatus } from "../Descriptor";
import type { HookEventDescriptor } from "../Descriptor";
import { HookEvent } from "../Names";
import { hookPayload } from "../Payload";

/**
 * A `summarize` node put a summary in place of earlier messages (its `operation.completed` event, for `summaries.session`, whose run result carries the compaction). `scope` is `turns` (earlier turns) or
 * `tool_loop` (the middle of the turn in flight); `address` is the model that wrote it.
 */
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
/** What the run of `summaries.session` leaves as its result when it compacted: the fields of the payload beside the node. */
const CompactionResultSchema = z.object(COMPACTION_SHAPE);
export const PostCompactPayloadSchema = hookPayload(HookEvent.PostCompact, { node: z.string(), ...COMPACTION_SHAPE });
export type PostCompactPayload = z.infer<typeof PostCompactPayloadSchema>;

export const PostCompact = {
  name: HookEvent.PostCompact,
  group: HookGroup.ContextAndMemory,
  capability: HookCapability.Observe,
  status: HookStatus.Emitted,
  source: { kinds: [AiAgentEventKind.OperationCompleted], place: null },
  matcherField: "scope",
  modifies: { input: null, output: null },
  schema: PostCompactPayloadSchema,
  fromLoop: (event) => {
    if (event.kind !== AiAgentEventKind.OperationCompleted || event.run.operation !== OPERATIONS["summaries.session"].id) {
      return null;
    }
    // the run's result is the compaction, in the payload's own names; a result that is not one is not a compaction
    const parsed = CompactionResultSchema.safeParse(event.run.result);
    return parsed.success ? { ...parsed.data, node: event.node } : null;
  },
} as const satisfies HookEventDescriptor;
