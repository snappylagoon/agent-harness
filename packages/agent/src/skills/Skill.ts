import { z } from "zod";

import { JsonValueSchema } from "@agent-harness/core/Base";
import { AiPromptParameterSchema, AiPromptSchema, renderPrompt } from "@agent-harness/core/Prompt";
import { AiToolSchema } from "@agent-harness/core/ToolDefinition";

/**
 * `AiSkill`: a prompt that ships a directory: its scripts are tools, its reference files are prompts.
 *
 * The loop renders skills; this module knows nothing of it. Phase 2's loop renders every skill with no inputs into the
 * system message, so it refuses a skill that declares a required parameter, which `aiSkillRendersWithoutInputs` tells it.
 * Skill routing, which skills a pass sees, is unmodelled in the spec too.
 */

/**
 * An `AiPrompt` (`name`, `description`, `template`, `parameters`, checked by the prompt's own rules) with a directory.
 * `tools` join the available tools and are declared only when also enabled: a skill never bypasses the enabled list.
 * `disableModelInvocation` keeps a skill out of the system message until something other than the model can invoke it.
 */
export const AiSkillSchema = z
  .strictObject({
    name: z.string().min(1),
    description: z.string().default(""),
    template: z.string(),
    parameters: z
      .array(AiPromptParameterSchema)
      .readonly()
      .default(() => []),
    directory: z.string(),
    tools: z
      .array(AiToolSchema)
      .readonly()
      .default(() => []),
    /** Not rendered in phase 2. */
    references: z
      .array(AiPromptSchema)
      .readonly()
      .default(() => []),
    license: z.string().nullable().default(null),
    /** The standard writes it as text ("Requires git and docker"); a mapping is accepted too. */
    compatibility: z.union([z.string(), z.record(z.string(), JsonValueSchema)]).nullable().default(null),
    metadata: z.record(z.string(), JsonValueSchema).nullable().default(null),
    allowedTools: z.array(z.string()).readonly().nullable().default(null),
    disableModelInvocation: z.boolean().default(false),
    /** Claude Code's `user-invocable: false`: a skill only the model may call. Recorded; a person's invocation honours it from step S2 of docs/specs/SKILLS_AND_MARKETPLACE_PLAN.md. */
    userInvocable: z.boolean().default(true),
    /** Claude Code's `context: fork`: the body is a task to hand to a sub-agent (its `delegate` tool), not instructions to follow in place. */
    forked: z.boolean().default(false),
    /** Claude Code's `agent`: the sub-agent a forked skill asks for; left out, the one that fits best. */
    agent: z.string().nullable().default(null),
    /** Claude Code's `paths`: globs; with any, the skill is offered only in a session whose working folder holds a file that matches one. */
    paths: z.array(z.string()).readonly().default(() => []),
    /** Claude Code's `when_to_use`: when the model should reach for the skill (shown with the description from step S3). */
    whenToUse: z.string().nullable().default(null),
    /** Claude Code's `argument-hint`, as a command file's. */
    argumentHint: z.string().nullable().default(null),
    /**
     * `inline`: rendered whole into the system message. `on_demand`: the system message lists its name and description,
     * and the `skills` tool gives the model its body when it asks.
     */
    loading: z.enum(["inline", "on_demand"]).default("inline"),
    /** Path in its directory to content: what a code tool finds under `skills/<name>/`. */
    files: z.record(z.string(), z.string()).default(() => ({})),
  })
  .superRefine((skill, ctx) => {
    // the prompt's own rules: the template is well formed and its parameters are declared and used
    const prompt = AiPromptSchema.safeParse({
      name: skill.name,
      description: skill.description,
      template: skill.template,
      parameters: skill.parameters,
    });
    if (!prompt.success) {
      for (const issue of prompt.error.issues) {
        ctx.addIssue({ code: "custom", message: issue.message });
      }
    }
    const names = skill.tools.map((tool) => tool.name);
    if (names.length !== new Set(names).size) {
      ctx.addIssue({ code: "custom", message: `skill '${skill.name}': tool names must be unique` });
    }
  })
  .readonly();
export type AiSkill = z.infer<typeof AiSkillSchema>;
export type AiSkillInput = z.input<typeof AiSkillSchema>;

/** Whether phase 2 can render it: no parameter it must be given. */
export function aiSkillRendersWithoutInputs(skill: AiSkill): boolean {
  return !skill.parameters.some((parameter) => parameter.required);
}

/** The skill's template with `inputs` interpolated (`renderPrompt`: unknown and missing required inputs are refused). */
export function aiSkillRender(skill: AiSkill, inputs: Readonly<Record<string, string>> = {}): string {
  return renderPrompt(
    AiPromptSchema.parse({
      name: skill.name,
      description: skill.description,
      template: skill.template,
      parameters: skill.parameters,
    }),
    inputs,
  );
}
