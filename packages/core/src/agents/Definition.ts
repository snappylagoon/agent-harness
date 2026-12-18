import { z } from "zod";

import { AiReasoningEffortSchema } from "../generation/Settings";
import { AGENT_FORMAT_VERSION, AGENT_SKILL_FILE_LIMITS, AgentShellProfile } from "./Names";

/** What a tool call may do, lowest first: `autoApprove` and `tools.access` take one. (`unknown` and `full` are never written in a file.) */
export const AgentAccess = { Read: "read", Write: "write", Delete: "delete" } as const;
export type AgentAccess = (typeof AgentAccess)[keyof typeof AgentAccess];
export const AGENT_ACCESS_ORDER: readonly AgentAccess[] = [AgentAccess.Read, AgentAccess.Write, AgentAccess.Delete];
const AgentAccessSchema = z.enum(AGENT_ACCESS_ORDER);

export const AGENT_SLUG = /^[a-z0-9]+(-[a-z0-9]+)*$/;
const SKILL_NAME = /^[a-z0-9][a-z0-9-]*(:[a-z0-9][a-z0-9-]*)?$/;
const SERVER_NAME = /^[A-Za-z0-9][A-Za-z0-9_.-]*$/;

const textOf = z.string().min(1);

/** A skill that travels inside the file: its text, and text files within the skill caps. */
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

/** A skill by reference: a name, resolved on the host, optionally pinned to the hash it had when shared. */
export const AgentSkillRefSchema = z.strictObject({ name: z.string().regex(SKILL_NAME), hash: z.string().regex(/^[0-9a-f]{12}$/).optional() });
export type AgentSkillRef = z.infer<typeof AgentSkillRefSchema>;

/** A skill entry as written: a name, a reference, or an inline skill. */
export const AgentSkillEntrySchema = z.union([z.string().regex(SKILL_NAME), AgentSkillRefSchema, AgentInlineSkillSchema]);
export type AgentSkillEntry = z.infer<typeof AgentSkillEntrySchema>;

/** The limits an agent may narrow (the keys of the loop budget, positive, never `null`: no limit would widen). */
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

/** A shell command rule: one line of text, up to 500 characters (the same rule as `denyCommands` of the permissions). */
const DenyCommandSchema = z.string().refine((rule) => rule.trim() !== "" && rule.length <= 500 && !/[\n\r\0]/.test(rule), "a command rule is one line, up to 500 characters");
const AgentShellProfileSchema = z.enum([AgentShellProfile.Default, AgentShellProfile.ReadOnly]);

/** The file. Unknown keys are errors that name the path. */
export const AgentDefinitionSchema = z
  .strictObject({
    version: z.literal(AGENT_FORMAT_VERSION),
    agent: z.string().regex(AGENT_SLUG, "lowercase words joined by hyphens"),
    description: textOf,
    instructions: textOf.optional(),
    instructionsFile: textOf.optional(),
    model: textOf.optional(),
    reasoning: AiReasoningEffortSchema.optional(),
    skills: z.array(AgentSkillEntrySchema).optional(),
    mcp: z.array(z.string().regex(SERVER_NAME)).optional(),
    tools: AgentToolsSchema.optional(),
    limits: AgentLimitsSchema.optional(),
    approvals: AgentApprovalsSchema.optional(),
    /** The catalog agents this agent may delegate to, by name (a lead with none offers no delegate). */
    delegates: z
      .array(z.string().regex(AGENT_SLUG, "lowercase words joined by hyphens"))
      .refine((names) => new Set(names).size === names.length, "each delegate once")
      .optional(),
    /** Shell commands this agent never runs (fnmatch patterns); a project or session adds more, never removes these. */
    deny_commands: z.array(DenyCommandSchema).optional(),
    /** `read_only`: a shell call runs only when every command in it only reads. A guardrail, not a sandbox. */
    shell_profile: AgentShellProfileSchema.optional(),
    /** The name of a browser access profile (docs/BROWSER_PROFILES.md) the host applies to every browser tool of this agent; the session type and the session add theirs, never remove one. Never shown to the model. */
    browser_profile: z.string().trim().min(1).max(80).optional(),
    /** The name of a computer access profile (docs/COMPUTER.md) the host applies to every computer tool of this agent: it limits which windows can be attached. Only the agent layer names one. Never shown to the model. */
    computer_profile: z.string().trim().min(1).max(80).optional(),
  })
  .refine((file) => (file.instructions === undefined) !== (file.instructionsFile === undefined), {
    path: ["instructions"],
    message: "give exactly one of instructions and instructionsFile",
  });
export type AgentDefinition = z.infer<typeof AgentDefinitionSchema>;
