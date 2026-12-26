import { z } from "zod";

import { AiReasoningEffortSchema } from "../generation/Settings";
import { AGENT_FORMAT_VERSION, AGENT_SKILL_FILE_LIMITS, AgentShellProfile } from "./Names";

export const AgentAccess = { Read: "read", Write: "write", Delete: "delete" } as const;
export type AgentAccess = (typeof AgentAccess)[keyof typeof AgentAccess];
export const AGENT_ACCESS_ORDER: readonly AgentAccess[] = [AgentAccess.Read, AgentAccess.Write, AgentAccess.Delete];
const AgentAccessSchema = z.enum(AGENT_ACCESS_ORDER);

export const AGENT_SLUG = /^[a-z0-9]+(-[a-z0-9]+)*$/;
const SKILL_NAME = /^[a-z0-9][a-z0-9-]*(:[a-z0-9][a-z0-9-]*)?$/;
const SERVER_NAME = /^[A-Za-z0-9][A-Za-z0-9_.-]*$/;

const textOf = z.string().min(1);

export const AgentInlineSkillSchema = z
  .strictObject({
    name: z.string().regex(SKILL_NAME),
    description: textOf,
    body: textOf,
    files: z.record(textOf, z.string()).optional(),
  })
  .superRefine((skill, ctx) => {
    const files = Object.entries(skill.files ?? {});
    const bytes = (text: string): number => new TextEncoder().encode(text).length;
    if (files.length > AGENT_SKILL_FILE_LIMITS.files) {
      ctx.addIssue({ code: "custom", path: ["files"], message: `at most ${AGENT_SKILL_FILE_LIMITS.files} files` });
    }
    let total = bytes(skill.body);
    for (const [path, text] of files) {
      total += bytes(text);
      if (bytes(text) > AGENT_SKILL_FILE_LIMITS.fileBytes) {
        ctx.addIssue({ code: "custom", path: ["files", path], message: `a file is at most ${AGENT_SKILL_FILE_LIMITS.fileBytes} bytes` });
      }
    }
    if (total > AGENT_SKILL_FILE_LIMITS.totalBytes) {
      ctx.addIssue({ code: "custom", path: ["files"], message: `a skill is at most ${AGENT_SKILL_FILE_LIMITS.totalBytes} bytes in all` });
    }
  });
export type AgentInlineSkill = z.infer<typeof AgentInlineSkillSchema>;

export const AgentSkillRefSchema = z.strictObject({ name: z.string().regex(SKILL_NAME), hash: z.string().regex(/^[0-9a-f]{12}$/).optional() });
export type AgentSkillRef = z.infer<typeof AgentSkillRefSchema>;

export const AgentSkillEntrySchema = z.union([z.string().regex(SKILL_NAME), AgentSkillRefSchema, AgentInlineSkillSchema]);
export type AgentSkillEntry = z.infer<typeof AgentSkillEntrySchema>;

export const AgentLimitsSchema = z.strictObject({
  maxSteps: z.number().int().min(1).optional(),
  maxTotalTokens: z.number().int().min(1).optional(),
  maxSeconds: z.number().gt(0).optional(),
  maxCostUsd: z.number().gt(0).optional(),
  maxOperationTokens: z.number().int().min(1).optional(),
});
export type AgentLimits = z.infer<typeof AgentLimitsSchema>;

export const AgentToolsSchema = z.strictObject({
  enabled: z.array(textOf).optional(),
  access: AgentAccessSchema.optional(),
});
export type AgentTools = z.infer<typeof AgentToolsSchema>;

export const AgentApprovalsSchema = z.strictObject({ autoApprove: AgentAccessSchema.optional() });
export type AgentApprovals = z.infer<typeof AgentApprovalsSchema>;

const AssignableAgentsSchema = z
  .array(z.string().regex(AGENT_SLUG, "lowercase words joined by hyphens"))
  .refine((names) => new Set(names).size === names.length, "each assignable agent once");

const DenyCommandSchema = z.string().refine((rule) => rule.trim() !== "" && rule.length <= 500 && !/[\n\r\0]/.test(rule), "a command rule is one line, up to 500 characters");
const AgentShellProfileSchema = z.enum([AgentShellProfile.Default, AgentShellProfile.ReadOnly]);

export const AgentDefinitionSchema = z
  .strictObject({
    version: z.literal(AGENT_FORMAT_VERSION),
    agent: z.string().regex(AGENT_SLUG, "lowercase words joined by hyphens"),
    description: textOf,
    instructions: textOf.optional(),
    instructionsFile: textOf.optional(),
    personality: z.string().trim().min(1).max(240).optional(),
    model: textOf.optional(),
    reasoning: AiReasoningEffortSchema.optional(),
    skills: z.array(AgentSkillEntrySchema).optional(),
    bootstrap_skill: z.string().regex(AGENT_SLUG).optional(),
    mcp: z.array(z.string().regex(SERVER_NAME)).optional(),
    tools: AgentToolsSchema.optional(),
    limits: AgentLimitsSchema.optional(),
    approvals: AgentApprovalsSchema.optional(),
    assignableAgents: AssignableAgentsSchema.optional(),
    /** @deprecated Legacy YAML and definition snapshots. */
    delegates: AssignableAgentsSchema.optional(),
    deny_commands: z.array(DenyCommandSchema).optional(),
    shell_profile: AgentShellProfileSchema.optional(),
    browser_profile: z.string().trim().min(1).max(80).optional(),
    computer_profile: z.string().trim().min(1).max(80).optional(),
  })
  .refine((file) => file.assignableAgents === undefined || file.delegates === undefined ||
    file.assignableAgents.length === file.delegates.length && file.assignableAgents.every((name) => file.delegates!.includes(name)), {
    path: ["assignableAgents"],
    message: "assignableAgents and legacy delegates must name the same agents",
  })
  .refine((file) => (file.instructions === undefined) !== (file.instructionsFile === undefined), {
    path: ["instructions"],
    message: "give exactly one of instructions and instructionsFile",
  });
export type AgentDefinition = z.infer<typeof AgentDefinitionSchema>;
