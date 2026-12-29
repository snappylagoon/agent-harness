import { OPERATIONS } from "@agent-harness/core/Authoring";
import { loadSkillTools } from "../Catalog";
import { CatalogCheck, CatalogPicks } from "../default/nodes/CatalogCheck";
import type { AiGraphStep } from "../engine/Step";
import { appendMessages } from "../engine/Transcript";
import type { AiAgentContext } from "../records/Context";
import { operationSettings } from "../records/Settings";

/** Restore tools for successful loads before the external host snapshots its MCP list. */
export async function prepareExternalSkills(context: AiAgentContext, step: AiGraphStep): Promise<AiAgentContext> {
  const taken = step.skillsTaken?.names(step.emit.conversationId) ?? [];
  if (taken.length > 0) {
    const skills = context.skills.filter((skill) => taken.includes(skill.name));
    const { message } = loadSkillTools(step.toolset, skills);
    if (message !== null) context = await appendMessages(context, [message], step);
  }
  // Selection only suggests skills. Turning it off leaves explicit loads intact.
  if (!operationSettings(context.settings.operations, OPERATIONS["catalogue.select"].id).enabled) return context;
  const output = await new CatalogCheck({ picks: CatalogPicks.Skills }).run({ context }, step);
  return await appendMessages(context, output.messages, step);
}
