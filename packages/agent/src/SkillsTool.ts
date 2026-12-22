
import { z } from "zod";

import { AiPromptError } from "@agent-harness/core/Prompt";
import { aiSkillInvoke } from "./skills/Invoke";
import type { AiSkill } from "./skills/Skill";
import { AiToolAccess } from "./tools/Contract";
import { LocalRuntime } from "./tools/Local";
import { CATALOG_TOOLS, SKILL_TURN_TOOLS } from "@agent-harness/core";
import { skillToolsFor } from "./Catalog";
import { SkillsTaken, listSkillsText, resourceCounts, skillFileText } from "./SkillResources";
import { SKILLS_TOOL } from "./tools/BuiltinNames";

export { SKILLS_TOOL };

export const SKILL_MISSING = "No skill named ";

export const SKILL_UNLOADABLE = "The skill '";

export function skillExpanded(output: string): boolean {
  return !output.startsWith(SKILL_MISSING) && !output.startsWith(SKILL_UNLOADABLE);
}

export function skillsByName(skills: readonly AiSkill[]): AiSkill[] {
  return [...skills].sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
}

export function onDemand(skills: readonly AiSkill[]): AiSkill[] {
  return skillsByName(skills.filter((s) => s.loading === "on_demand" && !s.disableModelInvocation));
}

/**
 * A skill that names tools in `hiddenWhenToolsLoaded` is a stand-in for them. Transition rule, evaluated again each time
 * the list is built:
 *   field empty or absent                  -> never hidden
 *   every named tool is loaded             -> hidden (left out of the on-demand listing and the catalogue check)
 *   at least one named tool is not loaded  -> present
 * A tool that loads later in the turn hides the skill on the next evaluation; a tool that is no longer loaded shows it again.
 * A hidden skill still loads by name through the skills tool.
 */
export function skillHidden(skill: Pick<AiSkill, "hiddenWhenToolsLoaded">, loaded: ReadonlySet<string>): boolean {
  return skill.hiddenWhenToolsLoaded.length > 0 && skill.hiddenWhenToolsLoaded.every((tool) => loaded.has(tool));
}

export function visibleSkills<T extends Pick<AiSkill, "hiddenWhenToolsLoaded">>(skills: readonly T[], loaded: ReadonlySet<string>): T[] {
  return skills.filter((skill) => !skillHidden(skill, loaded));
}

function escapeXml(text: string): string {
  return text.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");
}

export const SKILL_LISTING_LIMITS = { descriptionChars: 1536, totalChars: 8000 } as const;

const fitted = (text: string, room: number): string => (text.length <= room ? text : `${text.slice(0, Math.max(0, room - 1)).trimEnd()}…`);

export function skillSummary(skill: Pick<AiSkill, "description" | "whenToUse">): string {
  const full = skill.whenToUse === null ? skill.description : `${skill.description} ${skill.whenToUse}`.trim();
  return fitted(full.replace(/\s+/g, " "), SKILL_LISTING_LIMITS.descriptionChars);
}

export function availableSkills(skills: readonly AiSkill[]): string {
  const lines: string[] = [];
  let used = 0;
  let omitted = 0;
  for (const s of skillsByName(skills)) {
    const full = s.whenToUse === null ? s.description : `${s.description} ${s.whenToUse}`.trim();
    const name = escapeXml(s.name);
    const counts = Object.entries(resourceCounts(s)).map(([kind, n]) => `${n} ${kind}`).join(", ");
    const resources = counts === "" ? "" : `<resources>${counts}</resources>`;
    const withText = `<skill><name>${name}</name><description>${escapeXml(fitted(full, SKILL_LISTING_LIMITS.descriptionChars))}</description>${resources}</skill>`;
    const bare = `<skill><name>${name}</name></skill>`;
    const line = used + withText.length <= SKILL_LISTING_LIMITS.totalChars ? withText : bare;
    if (used + line.length > SKILL_LISTING_LIMITS.totalChars * 2) {
      omitted += 1;
      continue;
    }
    lines.push(line);
    used += line.length;
  }
  if (omitted > 0) {
    lines.push(`<more>${omitted} more skills are not listed; call the \`${SKILLS_TOOL}\` tool with a name to load one.</more>`);
  }
  const listed = lines.join("\n");
  return (
    `<available_skills>\n${listed}\n</available_skills>\n` +
    `Before following a skill, call the \`${SKILLS_TOOL}\` tool with its name to load its full instructions. A skill that is not listed is found with \`${SKILLS_TOOL}\` op \`list\`.`
  );
}

export function skillsRuntime(skills: readonly AiSkill[], taken: SkillsTaken = new SkillsTaken()): LocalRuntime {
  const byName = new Map(skills.map((s) => [s.name, s] as const));
  const runtime = new LocalRuntime();
  runtime.tool({
    name: SKILLS_TOOL,
    description:
      "Skills. `op` `load` (default): load the full instructions of `skill_name`, as listed in available_skills; pass `arguments` if the skill takes some. " +
      "`list`: find skills (`query`, `offset`, `limit`). `file`: list the files of `skill_name`, or read one with `path` (`offset` for the next page).",
    access: AiToolAccess.Read,
    timeoutSeconds: 10,
    input: z.object({
      op: z.enum(["load", "list", "file"]).optional(),
      skill_name: z.string().optional(),
      arguments: z.string().optional(),
      query: z.string().optional(),
      path: z.string().optional(),
      offset: z.number().int().min(0).optional(),
      limit: z.number().int().min(1).optional(),
    }),
    run: ({ op, skill_name: skillName, arguments: args, query, path, offset, limit }, context): string => {
      if (op === "list") {
        return listSkillsText(skills, taken, context.conversationId, { query, offset, limit });
      }
      if (skillName === undefined || skillName === "") {
        return `op '${op ?? "load"}' needs \`skill_name\`.`;
      }
      if (op === "file") {
        return skillFileText(skills, skillName, path, offset);
      }
      const skill = byName.get(skillName);
      if (skill === undefined) {
        const available = [...byName.keys()].sort().join(", ") || "none";
        return `${SKILL_MISSING}'${skillName}'. Available: ${available}.`;
      }
      let body: string;
      try {
        body = aiSkillInvoke(skill, { arguments: args ?? "", appendArguments: true });
      } catch (error) {
        if (error instanceof AiPromptError) {
          return `${SKILL_UNLOADABLE}${skillName}' could not be loaded: ${error.message}`;
        }
        throw error;
      }
      taken.add(context.conversationId, skill.name);
      const files = Object.keys(skill.files).sort();
      if (files.length > 0) {
        const listing = files.map((path) => `- ${skill.directory}/${path}`).join("\n");
        body = `${body}\n\nFiles of this skill, for the code tools:\n${listing}\n\nTo read one without a code tool, call \`${SKILLS_TOOL}\` with op \`file\`, this skill's name and the file's path.`;
      }
      const toolset = taken.toolset(context.conversationId);
      const declared = [...(skill.allowedTools ?? []), ...(SKILL_TURN_TOOLS[skill.name] ?? [])];
      if (toolset !== undefined && declared.length > 0) {
        const result = skillToolsFor(toolset, [{ name: skill.name, allowedTools: skill.allowedTools }])[0];
        const available = new Set<string>(result?.load ?? []);
        for (const entry of declared) {
          const name = entry.includes("(") ? entry.slice(0, entry.indexOf("(")).trim() : entry.trim();
          if (toolset.specs.has(name)) available.add(name);
        }
        const availList = [...available].sort();
        const unavailList = result?.unavailable ?? [];
        if (availList.length > 0) {
          body = `${body}\n\nTools of this skill (available): ${availList.join(", ")}`;
        }
        if (unavailList.length > 0) {
          body = `${body}\n\nTools of this skill (unavailable): ${unavailList.map((u) => `${u.name} (${u.why})`).join(", ")}`;
        }
      }
      return body;
    },
  });
  return runtime;
}
