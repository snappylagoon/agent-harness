import { COUNCIL_CONFIGURE_COMMAND, COUNCIL_ROSTER_ID, CouncilCollection } from "@agent-harness/plugin-council/Ui";
import { PROMPTS_DIR_ENV, USER_PROMPTS_DIR_ENV } from "@agent-harness/plugin-prompts";
import { runtimeToolEntry } from "@agent-harness/plugin-tools/Runtime";

/**
 * API server composition bindings: the concrete plugin-owned runtime values
 * that the server entry (prompt directories) and the settings tools (Council
 * roster/configure identity and runtime tool registration) consume.
 */
export const pluginServiceBindings = {
  PROMPTS_DIR_ENV,
  USER_PROMPTS_DIR_ENV,
  COUNCIL_CONFIGURE_COMMAND,
  COUNCIL_ROSTER_ID,
  CouncilCollection,
  runtimeToolEntry,
} as const;
