import { AgentScope, agentToYaml } from "@agent-harness/core";
import type { AgentDefinition, AgentParsed } from "@agent-harness/core";
import type { IAgentEntry } from "@agent-harness/kernel";
import { existsSync, readFileSync, statSync } from "node:fs";
import { dirname, join, resolve } from "node:path";

/** The suffix of an agent file: `<slug>.agent.yaml`. */
export const AGENT_FILE_SUFFIX = ".agent.yaml";

/** Where a project keeps its agents, below the project folder. */
export const PROJECT_AGENTS_FOLDER = ".agent-harness/agents";

/** Which of the scopes of a name wins: lower first. A bundle's agent is namespaced (`<bundle>:<slug>`), so it never competes. */
const RANK: Readonly<Record<AgentScope, number>> = {
  [AgentScope.Project]: 0,
  [AgentScope.User]: 1,
  [AgentScope.Shipped]: 2,
  [AgentScope.Bundle]: 3,
};

/** What the catalogue says of where an agent came from: `shipped`, `user`, `project` or `bundle:<name>`. */
export const originOf = (scope: AgentScope, bundle?: string): string => (scope === AgentScope.Bundle ? `${AgentScope.Bundle}:${bundle ?? ""}` : scope);

/** Only an agent of the user's folder or of a project can be edited or removed. */
export const canEditScope = (scope: AgentScope): boolean => scope === AgentScope.User || scope === AgentScope.Project;

/** The registry id: the slug, or `<bundle>:<slug>`. */
export const agentIdOf = (slug: string, scope: AgentScope, bundle?: string): string => (scope === AgentScope.Bundle ? `${bundle ?? ""}:${slug}` : slug);

/** An agent file that read, before the names are settled. */
export interface IAgentRead {
  readonly id: string;
  readonly scope: AgentScope;
  /** Where it was read: shown in a warning. */
  readonly path: string;
  readonly entry: IAgentEntry;
}

export interface IAgentWarning {
  readonly path: string;
  readonly message: string;
}

/** The registry entry of a parsed file. */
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

/**
 * One agent per id. A name taken in a higher scope shadows the lower one: project over user over shipped (a bundle's id is namespaced, so
 * it is never shadowed and never shadows). Within a scope the read that comes first wins. A loser is named in `shadowed`, with who beat it.
 */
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

// --- version history (docs/AGENTS.md, "Version history"): the key and the snapshot of an agent file ---

/** The history key of a user or project agent: `<scope>:<slug>`. Shipped and bundle agents have none (never versioned). */
export const agentKeyOf = (scope: AgentScope, slug: string): string => `${scope}:${slug}`;

/** The key of an entry, or null when it is not editable (shipped, bundle). */
export const agentKeyOfEntry = (entry: Pick<IAgentEntry, "origin" | "definition">): string | null =>
  entry.origin === AgentScope.User || entry.origin === AgentScope.Project ? agentKeyOf(entry.origin, (entry.definition as AgentDefinition).agent) : null;

/** The cap of an instructions file text kept in a snapshot (the history cap of a version is 256 KiB). */
const INSTRUCTIONS_FILE_CAP = 128 * 1024;

/** The text of the `instructionsFile` an agent names, read next to the agent file; undefined when it names none, is not there or is too big. */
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

/**
 * What a version of an agent holds: the normalised definition, its YAML (the normalised spelling, so a restore writes what was recorded), the
 * scope and, when the definition names an `instructionsFile`, that file's text. The text is in the snapshot but not in `agentRevision`, so a
 * change of only that file is a new version with the same revision.
 */
export function agentSnapshot(definition: AgentDefinition, scope: AgentScope, agentPath: string): Record<string, unknown> {
  const instructionsFileText = instructionsFileTextOf(definition, agentPath);
  return { definition, yaml: agentToYaml(definition), origin: scope, ...(instructionsFileText === undefined ? {} : { instructionsFileText }) };
}
