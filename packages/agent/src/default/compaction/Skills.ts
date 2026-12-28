import { aiMessageSkills, type AiMessage, type AiText } from "@agent-harness/core";

export const KEPT_SKILL_CHARS = 20_000;
export const KEPT_SKILLS_TOTAL_CHARS = 100_000;

/** The newest payload of each loaded skill of the covered messages, which a compact block takes with it. */
export function keptSkillParts(covered: readonly AiMessage[]): readonly AiText[] {
  const seen = new Set<string>();
  const kept: AiText[] = [];
  let spent = 0;
  for (const message of [...covered].reverse()) {
    for (const part of [...aiMessageSkills(message)].reverse()) {
      const name = part.source?.name as string;
      if (seen.has(name)) {
        continue;
      }
      seen.add(name);
      if (part.text.length > KEPT_SKILL_CHARS || spent + part.text.length > KEPT_SKILLS_TOTAL_CHARS) {
        continue;
      }
      spent += part.text.length;
      kept.push(part);
    }
  }
  return kept.reverse();
}
