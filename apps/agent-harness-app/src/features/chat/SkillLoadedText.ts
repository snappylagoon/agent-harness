import { formatBytes } from "../../lib/Format";
import type { SkillLoad, SkillToolWhyName, SkillToolsCheck } from "../../feed/Reducer";


export function loadedText(load: SkillLoad): string | null {
  if (load.skills.length === 0) {
    return null;
  }
  const names = load.skills.map((skill) => (skill.size > 0 ? `${skill.name} (${formatBytes(skill.size)})` : skill.name)).join(", ");
  const tools = load.tools.length === 0 ? "" : ` · tools added: ${load.tools.join(", ")}`;
  return `Loaded ${load.skills.length === 1 ? "skill" : "skills"} ${names}${tools}`;
}

export const unresolvedText = (name: string): string => `Skill ${name} was not found and was not loaded`;

export const toolsLoadedText = (check: SkillToolsCheck): string | null => (check.loaded.length === 0 ? null : `Skill ${check.skill}: tools loaded: ${check.loaded.join(", ")}`);

const WHY_WORDS: Readonly<Record<SkillToolWhyName, string>> = {
  denied: "denied",
  disabled: "disabled",
  missing: "missing",
  deferred_refused: "refused by the tool catalog",
};

export const toolUnavailableText = (skill: string, tool: { readonly name: string; readonly why: SkillToolWhyName }): string =>
  `Skill ${skill}: tool ${tool.name} is ${WHY_WORDS[tool.why] ?? tool.why} and was not loaded`;
