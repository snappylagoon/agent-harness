import type { AgentDefinition } from "./Definition";
import { normaliseAgent } from "./Parse";

export function agentToYaml(definition: AgentDefinition): string {
  return `${Bun.YAML.stringify(normaliseAgent(definition), null, 2)}\n`;
}
