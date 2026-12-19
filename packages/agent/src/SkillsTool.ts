/**
 * Skills that load on demand (`AiSkill.loading = "on_demand"`), as Strands' `AgentSkills` gave them.
 *
 * The system message lists each such skill by name and description (`availableSkills`); the `skills` tool gives the model
 * a skill's whole body, and the files it ships, when it asks for it by name. So a long skill costs nothing until it is
 * used, and the prompt's cache prefix does not change with what was loaded. The tool is the agent's own
 * (`tools/Own.ts`): offered whatever the enabled list says, `read`, never asked about.
 */

import { z } from "zod";

import { AiPromptError } from "@agent-harness/core/Prompt";
import { aiSkillInvoke } from "./skills/Invoke";
import type { AiSkill } from "./skills/Skill";
import { AiToolAccess } from "./tools/Contract";
import { LocalRuntime } from "./tools/Local";
import { CATALOG_TOOLS, SKILL_TURN_TOOLS } from "@agent-harness/core";
import { skillToolsFor } from "./Catalog";
import { SkillsTaken, listSkillsText, resourceCounts, skillFileText } from "./SkillResources";

export const SKILLS_TOOL = "skills";

/** The start of the text the tool answers with when the name is not a skill it holds. */
export const SKILL_MISSING = "No skill named ";

/** The start of the text the tool answers with when a skill's template cannot be rendered. */
export const SKILL_UNLOADABLE = "The skill '";

/**
 * Whether a succeeded `skills` call gave the model a skill's body (an expansion), and not the not-found or the could-not-load
 * text. The tool answers both as ordinary text, so the output tells them apart.
 */
export function skillExpanded(output: string): boolean {
  return !output.startsWith(SKILL_MISSING) && !output.startsWith(SKILL_UNLOADABLE);
}

/**
 * The skills by name, in code-unit order (not locale): the system text carries them, so its bytes must not depend on the
 * order a plugin registered them in.
 */
export function skillsByName(skills: readonly AiSkill[]): AiSkill[] {
  return [...skills].sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
}

/** The skills the model may load: on demand, and not kept from it, by name. */
export function onDemand(skills: readonly AiSkill[]): AiSkill[] {
  return skillsByName(skills.filter((s) => s.loading === "on_demand" && !s.disableModelInvocation));
}

/** `xml.sax.saxutils.escape`: the three characters that cannot stand in text. */
function escapeXml(text: string): string {
  return text.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");
}

/**
 * What the listing of on-demand skills may cost the system message (docs/specs/SKILLS_AND_MARKETPLACE_PLAN.md, S3): one description (with its
 * `when_to_use`) is cut at `descriptionChars`; once the lines pass `totalChars`, the next skills are listed by name only, and past a second
 * allowance of the same size the rest are counted in one line. A skill is never dropped from the tool: it loads by name whether listed or not.
 */
export const SKILL_LISTING_LIMITS = { descriptionChars: 1536, totalChars: 8000 } as const;

const fitted = (text: string, room: number): string => (text.length <= room ? text : `${text.slice(0, Math.max(0, room - 1)).trimEnd()}…`);

/** A skill's description with its `when_to_use`, on one line and cut at the listing's cap: what the listing and the check's note show of it. */
export function skillSummary(skill: Pick<AiSkill, "description" | "whenToUse">): string {
  const full = skill.whenToUse === null ? skill.description : `${skill.description} ${skill.whenToUse}`.trim();
  return fitted(full.replace(/\s+/g, " "), SKILL_LISTING_LIMITS.descriptionChars);
}

/** The block the system message carries for the skills that load on demand. */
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

/** The runtime of the `skills` tool over `skills`. */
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
    // `skill_name` is the model-facing name of the argument, as the Python tool declared it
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
