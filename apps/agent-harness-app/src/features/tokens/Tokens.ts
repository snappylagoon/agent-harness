import { formatTokens } from "../../lib/Format";

// Token counts in the screens. Every count is an ESTIMATE: the host has no real tokenizer, so the screens write "~" and say "estimate". When a real counter
// replaces the estimator behind `tokens.count` (and the `tokens` of the rows), only `tokens_method` changes and this file may say "exact" for that method.

/** The sentence that goes in a tooltip next to a count. */
export const ESTIMATE_NOTE = "An estimate, not an exact count: there is no real tokenizer yet.";

/** How a count is written: `~1.2k tokens`. */
export const tokensLabel = (tokens: number): string => `~${formatTokens(tokens)} tokens`;

type SkillTokens = { readonly loading: string; readonly tokens?: { readonly listing: number; readonly body: number; readonly files: number } | undefined };

/** What a skill always keeps in context: its listing line, and its body too when it loads inline (the whole skill is in the system message). */
export function alwaysInContext(skill: SkillTokens): number {
  const counts = skill.tokens;
  return counts === undefined ? 0 : counts.listing + (skill.loading === "inline" ? counts.body : 0);
}

/** The total of the skills in use: always in context, and what loading every body and file would add. */
export function skillTotals(skills: readonly SkillTokens[]): { readonly always: number; readonly onDemand: number } {
  let always = 0;
  let onDemand = 0;
  for (const skill of skills) {
    const counts = skill.tokens;
    if (counts === undefined) {
      continue;
    }
    always += alwaysInContext(skill);
    onDemand += (skill.loading === "inline" ? 0 : counts.body) + counts.files;
  }
  return { always, onDemand };
}

/** The tooltip of a skill's count: the three parts, then the note. */
export function skillTokensTitle(skill: SkillTokens): string {
  const counts = skill.tokens;
  return counts === undefined
    ? ""
    : `Always in context: ${tokensLabel(alwaysInContext(skill))}. Instructions: ${tokensLabel(counts.body)}. Attached files: ${tokensLabel(counts.files)}. ${ESTIMATE_NOTE}`;
}

/** The sum of the tokens of some tools. */
export const toolsTotal = (tools: readonly { readonly tokens: number }[]): number => tools.reduce((sum, tool) => sum + tool.tokens, 0);
