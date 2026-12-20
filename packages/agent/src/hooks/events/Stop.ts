import { z } from "zod";

import { HookCapability, HookGroup, HookStatus } from "../Descriptor";
import type { HookEventDescriptor } from "../Descriptor";
import { HookEvent } from "../Names";
import { hookPayload } from "../Payload";

export const StopPayloadSchema = hookPayload(HookEvent.Stop, {
  step: z.number().int(),
  stop_reason: z.string().nullable(),
  continues: z.number().int().min(0),
  answer_text: z.string().nullable(),
});
export type StopPayload = z.infer<typeof StopPayloadSchema>;

export const Stop = {
  name: HookEvent.Stop,
  group: HookGroup.PromptAndTurn,
  capability: HookCapability.GateBlock,
  status: HookStatus.Emitted,
  source: { kinds: [], place: "default/nodes/ExitGuard.ts: the exit_guard node, between the final answer and the end of the turn" },
  matcherField: null,
  modifies: { input: null, output: null },
  schema: StopPayloadSchema,
} as const satisfies HookEventDescriptor;
