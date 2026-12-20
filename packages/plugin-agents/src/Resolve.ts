import { AgentScope, agentToYaml } from "@agent-harness/core";
import type { AgentDefinition, AgentParsed } from "@agent-harness/core";
import type { IAgentEntry } from "@agent-harness/kernel";
import { existsSync, readFileSync, statSync } from "node:fs";
import { dirname, join, resolve } from "node:path";

export const AGENT_FILE_SUFFIX = ".agent.yaml";

export const PROJECT_AGENTS_FOLDER = ".agent-harness/agents";

const RANK: Readonly<Record<AgentScope, number>> = {
  [AgentScope.Project]: 0,
  [AgentScope.User]: 1,
  [AgentScope.Shipped]: 2,
  [AgentScope.Bundle]: 3,
};

export const originOf = (scope: AgentScope, bundle?: string): string => (scope === AgentScope.Bundle ? `${AgentScope.Bundle}:${bundle ?? ""}` : scope);

export const canEditScope = (scope: AgentScope): boolean => scope === AgentScope.User || scope === AgentScope.Project;

export const agentIdOf = (slug: string, scope: AgentScope, bundle?: string): string => (scope === AgentScope.Bundle ? `${bundle ?? ""}:${slug}` : slug);

export interface IAgentRead {
  readonly id: string;
  readonly scope: AgentScope;
  readonly path: string;
  readonly entry: IAgentEntry;
}

export interface IAgentWarning {
  readonly path: string;
  readonly message: string;
}

export function agentEntryOf(parsed: AgentParsed, scope: AgentScope, path: string, bundle?: string, instructionsText?: string): IAgentEntry {
  return {
    description: parsed.definition.description,
    version: parsed.revision,
    definition: parsed.definition,
    revision: parsed.revision,
    origin: originOf(scope, bundle),
    canEdit: canEditScope(scope),
    path,
    requires: parsed.requires,
    ...(instructionsText === undefined ? {} : { instructionsText }),
  };
}

export function shadowAgents(reads: readonly IAgentRead[]): { readonly kept: readonly IAgentRead[]; readonly shadowed: readonly IAgentWarning[] } {
  const winners = new Map<string, IAgentRead>();
  const shadowed: IAgentWarning[] = [];
  const lose = (loser: IAgentRead, winner: IAgentRead): void => {
    shadowed.push({ path: loser.path, message: `${loser.path}: agent "${loser.id}" (${loser.entry.origin}) is shadowed by ${winner.path} (${winner.entry.origin})` });
  };
  for (const read of reads.toSorted((a, b) => RANK[a.scope] - RANK[b.scope])) {
    const winner = winners.get(read.id);
    if (winner === undefined) {
      winners.set(read.id, read);
    } else {
      lose(read, winner);
    }
  }
  return { kept: [...winners.values()], shadowed };
}


export const agentKeyOf = (scope: AgentScope, slug: string): string => `${scope}:${slug}`;

export const agentKeyOfEntry = (entry: Pick<IAgentEntry, "origin" | "definition">): string | null =>
  entry.origin === AgentScope.User || entry.origin === AgentScope.Project ? agentKeyOf(entry.origin, (entry.definition as AgentDefinition).agent) : null;

const INSTRUCTIONS_FILE_CAP = 128 * 1024;

export function instructionsFileTextOf(definition: AgentDefinition, agentPath: string): string | undefined {
  if (definition.instructionsFile === undefined) {
    return undefined;
  }
  const file = resolve(join(dirname(agentPath), definition.instructionsFile));
  try {
    return existsSync(file) && statSync(file).size <= INSTRUCTIONS_FILE_CAP ? readFileSync(file, "utf8") : undefined;
  } catch {
    return undefined;
  }
}

export function agentSnapshot(definition: AgentDefinition, scope: AgentScope, agentPath: string): Record<string, unknown> {
  const instructionsFileText = instructionsFileTextOf(definition, agentPath);
  return { definition, yaml: agentToYaml(definition), origin: scope, ...(instructionsFileText === undefined ? {} : { instructionsFileText }) };
}
