import type { AgentDefinition } from "./Definition";
import { normaliseAgent } from "./Parse";

export function agentToYaml(definition: AgentDefinition): string {
  // Preserve the public YAML shape while both names are accepted on input.
  const { assignableAgents: _assignableAgents, ...legacyShape } = normaliseAgent(definition);
  return `${Bun.YAML.stringify(legacyShape, null, 2)}\n`;
}
