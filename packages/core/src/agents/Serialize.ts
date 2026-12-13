import type { AgentDefinition } from "./Definition";
import { normaliseAgent } from "./Parse";

/** The definition as the text of an `.agent.yaml`, in the normal spelling. Parsing it back gives the same revision. */
export function agentToYaml(definition: AgentDefinition): string {
  return `${Bun.YAML.stringify(normaliseAgent(definition), null, 2)}\n`;
}
