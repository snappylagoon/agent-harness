import { z } from "zod";

import { AiAgentEventKind } from "../../events/Kinds";
import { SKILLS_TOOL, skillExpanded } from "../../SkillsTool";
import { AiToolCallState } from "../../tools/Call";
import { HookCapability, HookGroup, HookStatus } from "../Descriptor";
import type { HookEventDescriptor } from "../Descriptor";
import { HookEvent } from "../Names";
import { hookPayload } from "../Payload";

/** What expanded: a skill (the `skills` tool) or a command (a `/name` that became the text of a message: `sendMessage` and `commands.run`, docs/COMMANDS.md). */
export const HookExpansionKind = { Skill: "skill", Command: "command" } as const;

/**
 * A skill expands into text that enters the context: the `skills` tool (`SkillsTool.ts`) gave the model a skill's body, that
 * is a `tool.result` of a succeeded `skills` call that found its skill. A name that is no skill, a skill that could not be
 * rendered and an inline skill (rendered once into the system message, never asked for) are not expansions.
 *
 * A command expansion is made by the session layer (`emitCommandExpansion`, `sessions/src/Commands.ts`), not by the loop: a message that starts
 * with `/name` and names a prompt command is replaced by the command's template, and this event says so (`kind: command`, `source: commands`,
 * `size` the characters of the expansion, `argument_keys` the names of the arguments that were given, never their values).
 *
 * `size` is the characters of the text the model read (the body and the listing of the skill's files). `source` is the
 * registry the skill came from (`skills`; the plugin row is in the provenance record). `argument_keys` are the names of the
 * inputs the skill or command was rendered with, never their values: the skills tool renders with none, so the list is empty for a skill.
 */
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
