import { z } from "zod";

import { HookCapability, HookGroup, HookStatus } from "../Descriptor";
import type { HookEventDescriptor } from "../Descriptor";
import { HookEvent } from "../Names";
import { hookPayload } from "../Payload";

/**
 * The agent is about to give its final answer and end the turn: the exit guard. Asked by the `exit_guard` node, after the
 * loop judged the answer final and before the turn ends (`turn.ended`). A delegate's turn asks `subagent_stop` instead.
 *
 * The gate allows, or keeps the turn going: `continue: true` or `block` both mean do not end, and the hook's `reason` is
 * added as an instruction message (role `user`, `[from hook <id>] <reason>`) before the next step (`docs/HOOKS.md`).
 * `continues` is how many times this turn was kept going already; `answer_text` is the answer, through the turn's screen
 * (`redact`) when it has one; `stop_reason` is the model's.
 */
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
