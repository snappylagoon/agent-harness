import { formatBytes } from "../../lib/Format";
import type { SkillLoad } from "../../feed/Reducer";

// The words of the `skill.loaded` rows, apart from the drawing so a test can read them.

/** `Loaded skill a (1.2 KB), b`, then `tools added: x, y` when the skills brought tools. Null when no skill loaded. */
export function loadedText(load: SkillLoad): string | null {
  if (load.skills.length === 0) {
    return null;
  }
  const names = load.skills.map((skill) => (skill.size > 0 ? `${skill.name} (${formatBytes(skill.size)})` : skill.name)).join(", ");
  const tools = load.tools.length === 0 ? "" : ` · tools added: ${load.tools.join(", ")}`;
  return `Loaded ${load.skills.length === 1 ? "skill" : "skills"} ${names}${tools}`;
}

export const unresolvedText = (name: string): string => `Skill ${name} was not found and was not loaded`;
