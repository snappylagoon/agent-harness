
import { z } from "zod";

import { AiPromptError, SKILL_TURN_TOOLS } from "@agent-harness/core/Authoring";
import { aiSkillInvoke } from "./skills/Invoke";
import type { AiSkill } from "./skills/Skill";
import { AiToolAccess } from "./tools/Contract";
import { LocalRuntime } from "./tools/Local";
import { skillToolsFor } from "./Catalog";
import { SkillsTaken, listSkillsText, skillFileText } from "./SkillResources";
import { SKILLS_TOOL } from "./tools/BuiltinNames";
import { SKILL_MISSING, SKILL_UNLOADABLE } from "./skills/Listing";

export { SKILLS_TOOL };

export { SKILL_MISSING, SKILL_UNLOADABLE, skillExpanded, skillsByName, onDemand, skillHidden, visibleSkills, SKILL_LISTING_LIMITS, skillSummary, availableSkills } from "./skills/Listing";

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
