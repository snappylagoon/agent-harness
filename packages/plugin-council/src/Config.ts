import { z } from "zod";

export const COUNCIL_ID = "council";
export const COUNCIL_RUN_COMMAND = "council:run";
export const COUNCIL_REPLY_COMMAND = "council:reply";
export const COUNCIL_QUESTION_LIMIT = 4_000;
export const COUNCIL_CONTEXT_LIMIT = 12_000;
export const CouncilCollection = { Presets: "presets", Runs: "runs" } as const;
export const DEFAULT_PRESET = "ask";
export const MAX_MEMBERS = 8;

export const MemberKind = { Model: "model", Agent: "agent" } as const;

const label = z.string().trim().min(1).max(80);
const address = z.string().trim().min(1).max(240);
const role = label.optional();
const memberSchema = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal(MemberKind.Model), model: address, role }),
  z.strictObject({ kind: z.literal(MemberKind.Agent), agentId: address, model: address.optional(), role }),
]);

export const presetSchema = z.strictObject({
  name: label,
  members: z.array(memberSchema).min(1).max(MAX_MEMBERS),
  count: z.number().int().min(1).max(MAX_MEMBERS),
  chair: address,
  instructions: z.string().trim().max(2000),
  minimumReplies: z.number().int().min(1).max(MAX_MEMBERS),
  timeoutSeconds: z.number().int().min(1).max(600),
}).refine((preset) => preset.minimumReplies <= preset.count && preset.count <= preset.members.length, {
  path: ["count"], message: "Choose a count between the minimum replies and roster size.",
});

export type Preset = z.infer<typeof presetSchema>;
export type Member = z.infer<typeof memberSchema>;

export function builtInPreset(id: string, model: string): Preset | undefined {
  const common = { count: 3, chair: model, minimumReplies: 2, timeoutSeconds: 120 };
  switch (id) {
    case DEFAULT_PRESET:
      return {
        ...common, name: "Ask", instructions: "Give a direct answer and preserve significant disagreements.",
        members: ["Analyst", "Skeptic", "Pragmatist"].map((role) => ({ kind: MemberKind.Model, model, role })),
      };
    case "plan":
      return {
        ...common, name: "Plan", instructions: "Give a practical plan, tradeoffs, and open risks.",
        members: ["Architect", "Pragmatist", "Skeptic"].map((role) => ({ kind: MemberKind.Model, model, role })),
      };
    case "code-plan":
      return {
        ...common, name: "Code Plan", instructions: "Give an implementation plan with file references and verification steps.",
        members: ["Architecture", "Implementation", "Verification"].map((role) => ({ kind: MemberKind.Agent, agentId: "explorer", role })),
      };
    case "code-review":
      return {
        ...common, name: "Code Review", instructions: "Deduplicate findings and rank them by severity. Include file references.",
        members: ["Correctness", "Reliability", "Coverage"].map((role) => ({ kind: MemberKind.Agent, agentId: "explorer", role })),
      };
    default:
      return undefined;
  }
}
