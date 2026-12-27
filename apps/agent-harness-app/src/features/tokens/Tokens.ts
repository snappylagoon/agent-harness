import { formatTokens } from "../../lib/Format";


export const ESTIMATE_NOTE = "Estimated with the local o200k_base tokenizer. Provider counts may differ.";

export const tokensLabel = (tokens: number): string => `~${formatTokens(tokens)} tokens`;

type SkillTokens = { readonly loading: string; readonly tokens?: { readonly listing: number; readonly body: number; readonly files: number } | undefined };

export function alwaysInContext(skill: SkillTokens): number {
  const counts = skill.tokens;
  return counts === undefined ? 0 : counts.listing + (skill.loading === "inline" ? counts.body : 0);
}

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

export function skillTokensTitle(skill: SkillTokens): string {
  const counts = skill.tokens;
  return counts === undefined
    ? ""
    : `Always in context: ${tokensLabel(alwaysInContext(skill))}. Instructions: ${tokensLabel(counts.body)}. Attached files: ${tokensLabel(counts.files)}. ${ESTIMATE_NOTE}`;
}

export const toolsTotal = (tools: readonly { readonly tokens: number }[]): number => tools.reduce((sum, tool) => sum + tool.tokens, 0);
