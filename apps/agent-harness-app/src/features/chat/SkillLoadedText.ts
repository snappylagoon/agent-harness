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
  missing: "not offered in this session",
  deferred_refused: "refused by the tool catalog",
};

export type UnavailableGroup = { readonly why: SkillToolWhyName; readonly names: readonly string[] };

/** One group per reason: a skill that needs a whole tool family (computer_*) that is off gets one line, not eight. */
export function unavailableGroups(tools: readonly { readonly name: string; readonly why: SkillToolWhyName }[]): UnavailableGroup[] {
  const groups = new Map<SkillToolWhyName, string[]>();
  for (const tool of tools) {
    groups.set(tool.why, [...(groups.get(tool.why) ?? []), tool.name]);
  }
  return [...groups].map(([why, names]) => ({ why, names }));
}

export const toolsUnavailableText = (skill: string, group: UnavailableGroup): string => {
  const why = WHY_WORDS[group.why] ?? group.why;
  return group.names.length === 1
    ? `Skill ${skill}: tool ${group.names[0]} is ${why} and was not loaded`
    : `Skill ${skill}: ${group.names.length} tools are ${why} and were not loaded: ${group.names.join(", ")}`;
};

/** Every tool the skill names is absent from the session (a tool family that is off): a quiet note, not an error. */
export const isFamilyOff = (check: SkillToolsCheck): boolean => check.loaded.length === 0 && check.unavailable.length > 0 && check.unavailable.every((tool) => tool.why === "missing");

export const toolsOffText = (check: SkillToolsCheck): string => `Skill ${check.skill} needs tools this session does not offer: ${check.unavailable.map((tool) => tool.name).join(", ")}`;
