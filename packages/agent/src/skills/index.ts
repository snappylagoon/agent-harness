/**
 * `skills/`: skills an agent can use: prompts that ship a directory, with tools and references.
 *
 * Not a layer, like `tools/`: the loop is handed skills and renders them, and nothing here may import `agent/`,
 * `sessions/` or `tools/`, so a skill cannot learn the loop or who runs its tools. A skill declares its tools as `core`
 * `AiTool`s; the enabled list still decides whether the model sees them.
 *
 * Phase 2 has the value, `AiSkill`. Loading skills from their directories (`SKILL.md`, scripts as tools, reference
 * files as prompts) is the package's next part.
 */
export { AiSkillSchema, aiSkillRender, aiSkillRendersWithoutInputs } from "./Skill";
export type { AiSkill, AiSkillInput } from "./Skill";
