import { z } from "zod";

import { JsonValueSchema } from "@agent-harness/core/Authoring";
import { AiPromptParameterSchema, AiPromptSchema, renderPrompt } from "@agent-harness/core/Authoring";
import { AiToolSchema } from "@agent-harness/core/Authoring";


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
    references: z
      .array(AiPromptSchema)
      .readonly()
      .default(() => []),
    license: z.string().nullable().default(null),
    compatibility: z.union([z.string(), z.record(z.string(), JsonValueSchema)]).nullable().default(null),
    metadata: z.record(z.string(), JsonValueSchema).nullable().default(null),
    allowedTools: z.array(z.string()).readonly().nullable().default(null),
    disableModelInvocation: z.boolean().default(false),
    userInvocable: z.boolean().default(true),
    forked: z.boolean().default(false),
    agent: z.string().nullable().default(null),
    paths: z.array(z.string()).readonly().default(() => []),
    whenToUse: z.string().nullable().default(null),
    hiddenWhenToolsLoaded: z.array(z.string()).readonly().default(() => []),
    argumentHint: z.string().nullable().default(null),
    loading: z.enum(["inline", "on_demand"]).default("inline"),
    files: z.record(z.string(), z.string()).default(() => ({})),
  })
  .superRefine((skill, ctx) => {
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

export function aiSkillRendersWithoutInputs(skill: AiSkill): boolean {
  return !skill.parameters.some((parameter) => parameter.required);
}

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
