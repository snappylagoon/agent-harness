import { z } from "zod";

import { OPERATIONS } from "@agent-harness/core/Authoring";
import { HookCapability, HookGroup, HookStatus } from "../Descriptor";
import type { HookEventDescriptor } from "../Descriptor";
import { HookEvent } from "../Names";
import { hookPayload } from "../Payload";

export const InstructionSourceKind = {
  AgentSpec: "agent_spec",
  SessionSettings: "session_settings",
  Skill: "skill",
  MemoryRecall: OPERATIONS["memory.recall"].id,
  Harness: "harness",
} as const;
export type InstructionSourceKind = (typeof InstructionSourceKind)[keyof typeof InstructionSourceKind];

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
