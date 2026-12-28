import { z } from "zod";
import { getCouncilUiBindings } from "./UiBindings";
import type { CouncilUiBindings } from "./UiBindings";
import { DEFAULT_PROJECT_AGENT } from "./BrowserContracts";
import type { AiReasoningEffort } from "@agent-harness/plugin-sdk";
import { PERSONALITY_SEEDS, type PersonalitySnapshot } from "./Personalities";

// The efforts the engine knows, as a schema made here: the model-selection entry stays free of zod for the browser.
function hostSchema<T extends z.ZodType>(make: (bindings: Readonly<CouncilUiBindings>) => T) {
  return z.unknown().transform((value, context): z.output<T> => {
    const parsed = make(getCouncilUiBindings()).safeParse(value);
    if (parsed.success) return parsed.data;
    for (const issue of parsed.error.issues) context.addIssue({ ...issue });
    return z.NEVER;
  });
}
const AiReasoningEffortSchema = hostSchema(({ aiReasoningEffortOf, AI_REASONING_EFFORTS }) =>
  z.custom<AiReasoningEffort>((value) => aiReasoningEffortOf(value) !== undefined, { message: `Expected one of: ${AI_REASONING_EFFORTS.join(", ")}` }));

export const COUNCIL_ID = "council";
export const COUNCIL_REPLY_COMMAND = "council:reply";
export const COUNCIL_CONFIGURE_COMMAND = "council:configure";
export const COUNCIL_SESSION_TYPE = COUNCIL_ID;
export const COUNCIL_SESSION_LABEL = COUNCIL_ID;

export function isCouncilConversation(session: { readonly sessionType: string; readonly labels: Readonly<Record<string, string>>; readonly parentSessionId?: string | null }): boolean {
  return session.sessionType === COUNCIL_SESSION_TYPE || (session.parentSessionId == null && session.labels[COUNCIL_SESSION_LABEL] === "true");
}
export const COUNCIL_ROSTER_ID = "roster";
export const COUNCIL_QUESTION_LIMIT = 4_000;
export const COUNCIL_CONTEXT_LIMIT = 12_000;
export const CouncilCollection = { Presets: "presets", BoardPresets: "board-presets", Runs: "runs", Rosters: "rosters" } as const;
export const DEFAULT_PRESET = "ask";
export const MAX_MEMBERS = 8;
/** How long a member may work with tools before it must write up what it found (seconds). */
export const DEFAULT_WRAP_UP_SECONDS = 300;
export const WRAP_UP_SECONDS_RANGE = { min: 10, max: 3600 } as const;
export const COUNCIL_BOARD_MAX_MEMBERS = 6;
export const COUNCIL_SKILL_LIMIT = 16;
/** The tools a read-only member keeps. A writable member has the full Assistant tool set. */
function readTools() {
  const { BuiltinTool, SKILLS_TOOL, ISSUE_READ } = getCouncilUiBindings();
  return [BuiltinTool.FileRead, BuiltinTool.Glob, BuiltinTool.Grep, SKILLS_TOOL, ISSUE_READ] as const;
}

export const MemberKind = { Model: "model", Agent: "agent" } as const;

const label = z.string().trim().min(1).max(80);
const address = z.string().trim().min(1).max(240);
const role = label.optional();
const skills = z.array(address).max(COUNCIL_SKILL_LIMIT).optional();
const systemPrompt = z.string().trim().max(COUNCIL_CONTEXT_LIMIT).optional();
/** Where a writable member works: its own git worktree (default) or the shared workspace. */
export const MemberIsolation = { Worktree: "worktree", Shared: "shared" } as const;
export type MemberIsolation = (typeof MemberIsolation)[keyof typeof MemberIsolation];
const isolationSchema = z.enum([MemberIsolation.Worktree, MemberIsolation.Shared]);
const configuration = {
  role,
  personality: address.nullable().optional(),
  harness: hostSchema(({ HARNESS_NAME, HARNESS_IDS }) => z.enum([HARNESS_NAME, ...HARNESS_IDS])).optional(),
  reasoning: AiReasoningEffortSchema.optional(),
  systemPrompt,
  skills,
  /** Legacy: old stored members may carry it. It is read and ignored. */
  tools: z.array(z.string().max(80)).max(16).optional(),
  /** Overrides the roster-level readOnly for this member. */
  readOnly: z.boolean().optional(),
  /** Overrides the roster-level isolation for this member. */
  isolation: isolationSchema.optional(),
};
const agentOf = (model: z.ZodString) => z.strictObject({ kind: z.literal(MemberKind.Agent), agentId: address.transform(id => getCouncilUiBindings().canonicalAgentId(id)), model: model.optional(), ...configuration });
const memberOf = (model: z.ZodString) => z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal(MemberKind.Model), model, ...configuration }),
  agentOf(model),
]);
const boardMemberSchema = memberOf(z.string().trim().max(240));

const councilOptions = {
  /** Default false: members can change files. True restricts them to the read tools. */
  readOnly: z.boolean().optional(),
  /** Default "worktree": a writable member works in its own git worktree. "shared" uses the session workspace. */
  isolation: isolationSchema.optional(),
  sharedInstructions: z.string().trim().max(COUNCIL_CONTEXT_LIMIT).optional(),
  synthesisInstructions: z.string().trim().max(2000).optional(),
  minimumReplies: z.number().int().min(1).max(MAX_MEMBERS).optional(),
  wrapUpSeconds: z.number().int().min(WRAP_UP_SECONDS_RANGE.min).max(WRAP_UP_SECONDS_RANGE.max).optional(),
};

export const rosterSchema = z.strictObject({
  ...councilOptions,
  members: z.array(boardMemberSchema).min(1).max(COUNCIL_BOARD_MAX_MEMBERS),
  chair: boardMemberSchema,
});
export const boardPresetSchema = z.strictObject({ name: label, roster: rosterSchema });
export type CouncilBoardPreset = z.infer<typeof boardPresetSchema>;
const sessionMember = z.discriminatedUnion("kind", [
  agentOf(address).omit({ tools: true }),
  z.strictObject({ kind: z.literal(MemberKind.Model), model: z.string().trim().max(240), ...configuration })
    .omit({ tools: true }).required({ harness: true }),
]);
export const sessionRosterSchema = z.strictObject({
  ...councilOptions,
  members: z.array(sessionMember).min(1).max(COUNCIL_BOARD_MAX_MEMBERS),
  chair: sessionMember,
});
export type CouncilSessionRoster = z.infer<typeof sessionRosterSchema>;
export const referenceSchema = z.strictObject({
  kind: hostSchema(({ ContextReferenceKind }) => z.enum([ContextReferenceKind.Skill, ContextReferenceKind.File, ContextReferenceKind.Folder])),
  id: z.string().min(1).max(4096),
  label: z.string().max(4096).optional(),
});
export const referencesSchema = z.array(referenceSchema).max(32);

export const presetSchema = z.strictObject({
  name: label,
  members: z.array(boardMemberSchema).min(1).max(MAX_MEMBERS),
  count: z.number().int().min(1).max(MAX_MEMBERS),
  chair: address,
  chairPersonality: address.nullable().optional(),
  chairSkills: skills,
  chairSystemPrompt: systemPrompt,
  sharedInstructions: z.string().trim().max(COUNCIL_CONTEXT_LIMIT).optional(),
  readOnly: z.boolean().optional(),
  isolation: isolationSchema.optional(),
  chairReasoning: AiReasoningEffortSchema.optional(),
  instructions: z.string().trim().max(2000),
  minimumReplies: z.number().int().min(1).max(MAX_MEMBERS),
  wrapUpSeconds: z.number().int().min(WRAP_UP_SECONDS_RANGE.min).max(WRAP_UP_SECONDS_RANGE.max).optional(),
  // Accept saved presets from before Council used session limits.
  timeoutSeconds: z.number().int().min(1).max(600).optional(),
}).refine((preset) => preset.minimumReplies <= preset.count && preset.count <= preset.members.length, {
  path: ["count"], message: "Choose a count between the minimum replies and roster size.",
});

export type Preset = Omit<z.infer<typeof presetSchema>, "members"> & { readonly members: readonly Member[] };
export type Member = z.infer<typeof boardMemberSchema> & { readonly personalitySnapshot?: PersonalitySnapshot | null };
export type CouncilRoster = z.infer<typeof rosterSchema>;
export type CouncilReference = z.infer<typeof referenceSchema>;

export function memberReadOnly(member: { readonly readOnly?: boolean }, rosterReadOnly?: boolean): boolean {
  return member.readOnly ?? rosterReadOnly ?? false;
}

/** The resolved isolation: the member, then the roster, then a worktree. Stored data without the field reads as a worktree. */
export function memberIsolation(member: { readonly isolation?: MemberIsolation }, rosterIsolation?: MemberIsolation): MemberIsolation {
  return member.isolation ?? rosterIsolation ?? MemberIsolation.Worktree;
}

/** The tool set of a member: the read tools when read only, otherwise null (the full Assistant tool set). */
export function councilMemberTools(readOnly: boolean): readonly ReturnType<typeof readTools>[number][] | null {
  return readOnly ? readTools() : null;
}

/** A native harness runs its own tools, so Read only cannot restrict it. */
export function readOnlyUnenforced(member: Member): boolean {
  return usesNativeHarness(member);
}

export function usesNativeHarness(member: Member): boolean {
  return member.harness !== undefined && member.harness !== getCouncilUiBindings().HARNESS_NAME;
}

export function builtInPreset(id: string, model: string): Preset | undefined {
  const common = { count: 3, chair: model, minimumReplies: 2, chairPersonality: "chair" };
  switch (id) {
    case DEFAULT_PRESET:
      return {
        ...common, name: "Ask", instructions: "Give a direct answer and preserve significant disagreements.",
        members: PERSONALITY_SEEDS.filter(({ id }) => id === "analyst" || id === "skeptic" || id === "pragmatist")
          .map(({ id, name }) => ({ kind: MemberKind.Model, model, personality: id, role: name })),
      };
    case "plan":
      return {
        ...common, name: "Plan", instructions: "Give a practical plan, tradeoffs, and open risks.",
        members: [["Architect", "analyst"], ["Pragmatist", "pragmatist"], ["Skeptic", "skeptic"]]
          .map(([role, personality]) => ({ kind: MemberKind.Model, model, role, personality })),
      };
    case "code-plan":
      return {
        ...common, readOnly: true, name: "Code Plan", instructions: "Give an implementation plan with file references and verification steps.",
        members: [["Architecture", "analyst"], ["Implementation", "pragmatist"], ["Verification", "reviewer"]]
          .map(([role, personality]) => ({ kind: MemberKind.Agent, agentId: DEFAULT_PROJECT_AGENT, role, personality })),
      };
    case "code-review":
      return {
        ...common, readOnly: true, name: "Code Review", instructions: "Deduplicate findings and rank them by severity. Include file references.",
        members: [["Correctness", "reviewer"], ["Reliability", "skeptic"], ["Coverage", "analyst"]]
          .map(([role, personality]) => ({ kind: MemberKind.Agent, agentId: DEFAULT_PROJECT_AGENT, role, personality })),
      };
    default:
      return undefined;
  }
}
