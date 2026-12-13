import { z } from "zod";

import { OPERATIONS } from "@agent-harness/core";
import { HookCapability, HookGroup, HookStatus } from "../Descriptor";
import type { HookEventDescriptor } from "../Descriptor";
import { HookEvent } from "../Names";
import { hookPayload } from "../Payload";

/** Where a piece of the turn's instructions comes from (the wire values). */
export const InstructionSourceKind = {
  AgentSpec: "agent_spec",
  SessionSettings: "session_settings",
  Skill: "skill",
  MemoryRecall: OPERATIONS["memory.recall"].id,
  Harness: "harness",
} as const;
export type InstructionSourceKind = (typeof InstructionSourceKind)[keyof typeof InstructionSourceKind];

/**
 * The instructions of a turn were assembled into its context, once, before its first model call (not once per call). Each
 * source is its `kind`, a `name` (the agent's id, a skill's name, a role node's name) and the number of characters it adds;
 * `chars` is their sum. NEVER the text itself.
 *
 * The agent spec's instructions and a session's `instructions.text` are joined before the turn starts, so they arrive as one
 * `agent_spec` source (`session_settings` is part of the catalogue for a host that lists it apart). A turn with no
 * instructions, no skills and no recalled facts emits nothing.
 */
export const InstructionsLoadedPayloadSchema = hookPayload(HookEvent.InstructionsLoaded, {
  step: z.number().int(),
  sources: z.array(
    z.strictObject({ kind: z.enum(InstructionSourceKind), name: z.string(), chars: z.number().int().min(0) }),
  ),
  chars: z.number().int().min(0),
});
export type InstructionsLoadedPayload = z.infer<typeof InstructionsLoadedPayloadSchema>;

export const InstructionsLoaded = {
  name: HookEvent.InstructionsLoaded,
  group: HookGroup.ContextAndMemory,
  capability: HookCapability.Observe,
  status: HookStatus.Emitted,
  source: { kinds: [], place: "the `generate` node, on the turn's first model call: the sources assembled into the context" },
  matcherField: null,
  modifies: { input: null, output: null },
  schema: InstructionsLoadedPayloadSchema,
} as const satisfies HookEventDescriptor;
