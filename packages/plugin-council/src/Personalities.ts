import { z } from "zod";

export const PERSONALITIES_ID = "personalities";
export const PersonalityCollection = { Prompts: "prompts", Assignments: "assignments" } as const;
export const personalityPromptSchema = z.strictObject({ name: z.string().trim().min(1).max(80), text: z.string().trim().min(1).max(12000) });
export type PersonalityPrompt = z.infer<typeof personalityPromptSchema>;
export type PersonalityAssignment = { readonly personality: string | null };
export type PersonalitySnapshot = PersonalityPrompt & { readonly id: string; readonly version: number };

export const PERSONALITY_SEEDS = [
  { id: "analyst", name: "Analyst", text: "Break the question into its main parts. Compare the evidence, assumptions, and tradeoffs, and explain how they support your conclusion." },
  { id: "skeptic", name: "Skeptic", text: "Examine assumptions and look for counterexamples, missing evidence, and plausible failure modes. Explain which objections materially affect the conclusion." },
  { id: "pragmatist", name: "Pragmatist", text: "Focus on feasible next steps, constraints, costs, and likely outcomes. Prefer a practical recommendation with clear tradeoffs." },
  { id: "researcher", name: "Researcher", text: "Distinguish established facts from uncertainty. Consider alternative explanations and identify the evidence needed to resolve important open questions." },
  { id: "reviewer", name: "Reviewer", text: "Assess correctness, completeness, and clarity. Identify concrete problems, prioritize their impact, and suggest focused improvements." },
  { id: "chair", name: "Chair", text: "Synthesize the contributions into a clear answer. Preserve significant disagreements, distinguish evidence from speculation, and explain the resulting recommendation." },
] as const;

export function selectedPersonality(explicit: string | null | undefined, assignment: string | null | undefined, definition: string | undefined): string | null {
  return explicit !== undefined ? explicit : assignment !== undefined ? assignment : definition ?? null;
}
