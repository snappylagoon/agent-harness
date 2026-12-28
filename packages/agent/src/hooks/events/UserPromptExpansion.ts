import { z } from "zod";

import { AiAgentEventKind } from "../../events/Kinds";
import { SKILLS_TOOL } from "../../tools/BuiltinNames";
import { skillExpanded } from "../../skills/Listing";
import { AiToolCallState } from "../../tools/Call";
import { HookCapability, HookGroup, HookStatus } from "../Descriptor";
import type { HookEventDescriptor } from "../Descriptor";
import { HookEvent } from "../Names";
import { hookPayload } from "../Payload";

export const HookExpansionKind = { Skill: "skill", Prompt: "prompt", Command: "command" } as const;

export const UserPromptExpansionPayloadSchema = hookPayload(HookEvent.UserPromptExpansion, {
  name: z.string().min(1),
  kind: z.enum(HookExpansionKind),
  source: z.string().min(1),
  size: z.number().int().min(0),
  argument_keys: z.array(z.string()),
});
export type UserPromptExpansionPayload = z.infer<typeof UserPromptExpansionPayloadSchema>;

export const UserPromptExpansion = {
  name: HookEvent.UserPromptExpansion,
  group: HookGroup.PromptAndTurn,
  capability: HookCapability.Observe,
  status: HookStatus.Emitted,
  source: { kinds: [AiAgentEventKind.ToolResult], place: null },
  matcherField: "name",
  modifies: { input: null, output: null },
  schema: UserPromptExpansionPayloadSchema,
  fromLoop: (event) => {
    if (event.kind !== AiAgentEventKind.ToolResult || event.call.name !== SKILLS_TOOL || event.call.state !== AiToolCallState.Succeeded) {
      return null;
    }
    const output = event.call.result?.output ?? "";
    const name = event.call.input["skill_name"];
    if (typeof name !== "string" || name === "" || !skillExpanded(output)) {
      return null;
    }
    return { name, kind: HookExpansionKind.Skill, source: "skills", size: output.length, argument_keys: [] };
  },
} as const satisfies HookEventDescriptor;
