import { fnmatchCase } from "@agent-harness/agent";
import { SkillReferenceSource, SkillReferenceStatus } from "@agent-harness/core";

export interface ISkillReferenceInput {
  readonly allowedTools: readonly string[] | null;
  readonly body: string;
  readonly tools: readonly { readonly name: string }[];
}

export interface IRegistryTool {
  readonly name: string;
  readonly server: string | null;
  readonly plugin: string | null;
  readonly enabled: boolean;
}

export interface IReferenceServer {
  readonly id: string;
  readonly enabled: boolean;
}

export interface ISkillReferenceScope {
  readonly enabledTools?: ReadonlySet<string>;
}

interface IToolOwner {
  readonly server: string | null;
  readonly plugin: string | null;
}

interface ISkillToolReferenceState {
  readonly name: string;
  readonly source: SkillReferenceSource;
  readonly status: SkillReferenceStatus;
  readonly candidates: readonly string[];
}

export type ISkillToolReference = ISkillToolReferenceState & IToolOwner;

export interface ISkillServerReference {
  readonly id: string;
  readonly source: SkillReferenceSource;
  readonly status: SkillReferenceStatus;
}

export interface ISkillReferences {
  readonly tools: readonly ISkillToolReference[];
  readonly mcp_servers: readonly ISkillServerReference[];
}

const MCP_SEPARATOR = "___";
const PATTERN_CHARS = /[*?[]/;
const WORD = /[A-Za-z0-9_-]+/g;

export function skillBodyWords(body: string): string[] {
  return [...new Set(body.match(WORD) ?? [])];
}

export function resolveSkillReferences(
  skill: ISkillReferenceInput,
  registry: readonly IRegistryTool[],
  servers: readonly IReferenceServer[],
  scope: ISkillReferenceScope = {},
): ISkillReferences {
  const byName = new Map(registry.map((tool) => [tool.name, tool]));
  const serverById = new Map(servers.map((server) => [server.id, server]));
  const isOn = (tool: IRegistryTool): boolean => {
    const server = tool.server === null ? undefined : serverById.get(tool.server);
    if (server !== undefined && !server.enabled) {
      return false;
    }
    return tool.enabled && (scope.enabledTools === undefined || scope.enabledTools.has(tool.name));
  };
  const statusOf = (tool: IRegistryTool): SkillReferenceStatus => (isOn(tool) ? SkillReferenceStatus.Found : SkillReferenceStatus.Disabled);
  const entry = (name: string, source: SkillReferenceSource, status: SkillReferenceStatus, tool: IRegistryTool | null, candidates: readonly string[] = []): ISkillToolReference => ({
    name,
    source,
    status,
    server: tool?.server ?? null,
    plugin: tool?.plugin ?? null,
    candidates,
  });

  const tools: ISkillToolReference[] = [];
  const seen = new Set<string>();
  for (const declared of skill.allowedTools ?? []) {
    if (seen.has(declared)) {
      continue;
    }
    seen.add(declared);
    const exact = byName.get(declared);
    if (exact !== undefined) {
      tools.push(entry(declared, SkillReferenceSource.Declared, statusOf(exact), exact));
    } else if (PATTERN_CHARS.test(declared)) {
      const matches = registry.filter((tool) => fnmatchCase(tool.name, declared));
      const status = matches.length === 0 ? SkillReferenceStatus.Missing : matches.some(isOn) ? SkillReferenceStatus.Found : SkillReferenceStatus.Disabled;
      tools.push(entry(declared, SkillReferenceSource.Declared, status, null));
    } else {
      const fits = declared.includes(MCP_SEPARATOR) ? [] : registry.filter((tool) => tool.server !== null && tool.name.endsWith(`${MCP_SEPARATOR}${declared}`));
      const servers = new Set(fits.map((tool) => tool.server));
      if (servers.size > 1) {
        tools.push(entry(declared, SkillReferenceSource.Declared, SkillReferenceStatus.Ambiguous, null, fits.map((tool) => tool.name)));
      } else if (fits.length === 1) {
        tools.push(entry(declared, SkillReferenceSource.Declared, statusOf(fits[0] as IRegistryTool), fits[0] as IRegistryTool));
      } else {
        tools.push(entry(declared, SkillReferenceSource.Declared, SkillReferenceStatus.Missing, null));
      }
    }
  }

  const mcpServers: ISkillServerReference[] = [];
  for (const word of skillBodyWords(skill.body)) {
    const tool = byName.get(word);
    if (tool !== undefined) {
      if (!seen.has(word)) {
        seen.add(word);
        tools.push(entry(word, SkillReferenceSource.Detected, statusOf(tool), tool));
      }
      continue;
    }
    const server = serverById.get(word);
    if (server !== undefined) {
      mcpServers.push({ id: word, source: SkillReferenceSource.Detected, status: server.enabled ? SkillReferenceStatus.Found : SkillReferenceStatus.Disabled });
    }
  }

  for (const own of skill.tools) {
    tools.push(entry(own.name, SkillReferenceSource.Own, SkillReferenceStatus.Found, null));
  }
  return { tools, mcp_servers: mcpServers };
}

export function countBroken(references: ISkillReferences): number {
  const broken = (status: SkillReferenceStatus): boolean => status !== SkillReferenceStatus.Found;
  return references.tools.filter((tool) => broken(tool.status)).length + references.mcp_servers.filter((server) => broken(server.status)).length;
}
