import { createHash } from "node:crypto";

import { AgentDefinitionSchema } from "./Definition";
import type { AgentDefinition, AgentInlineSkill, AgentSkillRef } from "./Definition";
import { AgentScope } from "./Names";
import { agentPath, agentRefusals } from "./Refusals";
import type { AgentFileError } from "./Refusals";

export type AgentRequires = {
  readonly skills: readonly AgentSkillRef[];
  readonly mcp: readonly string[];
  readonly tools: readonly string[];
};

export type AgentParsed = {
  readonly definition: AgentDefinition;
  readonly revision: string;
  readonly requires: AgentRequires;
};
export type AgentParseResult = ({ readonly ok: true } & AgentParsed) | { readonly ok: false; readonly errors: readonly AgentFileError[] };

const isInline = (skill: AgentSkillRef | AgentInlineSkill): skill is AgentInlineSkill => "body" in skill;
const byName = (a: { name: string }, b: { name: string }): number => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0);
const unique = (items: readonly string[]): string[] => [...new Set(items)].sort();
const text = (value: string): string => value.replaceAll("\r\n", "\n").trim();

/** Also reads historical definition snapshots that have not passed through the current parser. */
export function assignableAgentsOf(definition: Pick<AgentDefinition, "assignableAgents" | "delegates">): readonly string[] {
  return definition.assignableAgents ?? definition.delegates ?? [];
}

export function normaliseAgent(definition: AgentDefinition): AgentDefinition {
  const seen = new Set<string>();
  const skills = (definition.skills ?? [])
    .map((entry): AgentSkillRef | AgentInlineSkill => (typeof entry === "string" ? { name: entry } : entry))
    .filter((entry) => !seen.has(entry.name) && seen.add(entry.name))
    .map((entry) => (isInline(entry) ? { ...entry, description: text(entry.description), body: text(entry.body) } : entry));
  const enabled = definition.tools?.enabled === undefined ? undefined : unique(definition.tools.enabled);
  const tools = { ...definition.tools, ...(enabled === undefined ? {} : { enabled }) };
  const group = <T extends object>(value: T | undefined): T | undefined => (value === undefined || Object.keys(value).length === 0 ? undefined : value);
  const assignableAgents = unique(assignableAgentsOf(definition));
  const out: Record<string, unknown> = {
    version: definition.version,
    agent: definition.agent,
    description: text(definition.description),
    instructions: definition.instructions === undefined ? undefined : text(definition.instructions),
    instructionsFile: definition.instructionsFile,
    personality: definition.personality,
    model: definition.model,
    reasoning: definition.reasoning,
    skills: skills.length === 0 ? undefined : skills,
    bootstrap_skill: definition.bootstrap_skill,
    mcp: definition.mcp === undefined || definition.mcp.length === 0 ? undefined : unique(definition.mcp),
    tools: group(tools),
    limits: group(definition.limits),
    approvals: group(definition.approvals),
    assignableAgents: assignableAgents.length === 0 ? undefined : assignableAgents,
    // Keep the public legacy view available to callers during the cross-package migration.
    delegates: assignableAgents.length === 0 ? undefined : assignableAgents,
    deny_commands: definition.deny_commands === undefined || definition.deny_commands.length === 0 ? undefined : [...new Set(definition.deny_commands)],
    shell_profile: definition.shell_profile,
    browser_profile: definition.browser_profile,
    computer_profile: definition.computer_profile,
  };
  return Object.fromEntries(Object.entries(out).filter(([, value]) => value !== undefined)) as AgentDefinition;
}

function canonical(value: unknown): string {
  if (Array.isArray(value)) {
    return `[${value.map(canonical).join(",")}]`;
  }
  if (typeof value === "object" && value !== null) {
    const entries = Object.entries(value)
      .filter(([, item]) => item !== undefined)
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
    return `{${entries.map(([key, item]) => `${JSON.stringify(key)}:${canonical(item)}`).join(",")}}`;
  }
  return JSON.stringify(value);
}

export function agentRevision(definition: AgentDefinition): string {
  // Hash the established spelling so stored revision pins and idempotent saves remain valid.
  const { assignableAgents: _assignableAgents, ...legacyShape } = normaliseAgent(definition);
  return createHash("sha256").update(canonical(legacyShape)).digest("hex").slice(0, 12);
}

export function agentRequires(definition: AgentDefinition): AgentRequires {
  const named = normaliseAgent(definition);
  const skills = (named.skills ?? []).filter((entry): entry is AgentSkillRef => typeof entry !== "string" && !isInline(entry));
  return { skills: skills.toSorted(byName), mcp: named.mcp ?? [], tools: named.tools?.enabled ?? [] };
}

type Issue = { code: string; path: readonly PropertyKey[]; message: string; keys?: string[]; errors?: Issue[][] };

function issueErrors(issue: Issue, base: readonly PropertyKey[], raw: unknown): AgentFileError[] {
  const path = [...base, ...issue.path];
  if (issue.code === "unrecognized_keys") {
    return (issue.keys ?? []).map((key) => ({ path: agentPath([...path, key]), message: "unknown key" }));
  }
  if (issue.code === "invalid_union" && issue.errors !== undefined) {
    const close = issue.errors.filter((branch) => !branch.some((inner) => inner.path.length === 0 && inner.code === "invalid_type"));
    const value = path.reduce<unknown>((at, key) => (typeof at === "object" && at !== null ? (at as Record<PropertyKey, unknown>)[key] : undefined), raw);
    const inline = typeof value === "object" && value !== null && ("body" in value || "description" in value || "files" in value);
    const best = inline ? issue.errors.at(-1) : close.toSorted((a, b) => a.length - b.length)[0];
    if (best !== undefined && (inline || close.length > 0)) {
      return best.flatMap((inner) => issueErrors(inner, path, raw));
    }
  }
  return [{ path: agentPath(path), message: issue.message }];
}

export function checkAgent(raw: unknown, scope: AgentScope = AgentScope.User): AgentParseResult {
  const refused = agentRefusals(raw, scope);
  if (refused.length > 0) {
    return { ok: false, errors: refused };
  }
  const result = AgentDefinitionSchema.safeParse(raw);
  if (!result.success) {
    return { ok: false, errors: result.error.issues.flatMap((issue) => issueErrors(issue, [], raw)) };
  }
  const definition = normaliseAgent(result.data);
  return { ok: true, definition, revision: agentRevision(definition), requires: agentRequires(definition) };
}

export function parseAgentYaml(source: string, scope: AgentScope = AgentScope.User): AgentParseResult {
  let raw: unknown;
  try {
    raw = Bun.YAML.parse(source);
  } catch (error) {
    return { ok: false, errors: [{ path: "", message: `not valid YAML: ${error instanceof Error ? error.message : String(error)}` }] };
  }
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
    return { ok: false, errors: [{ path: "", message: "a file is a mapping of keys" }] };
  }
  return checkAgent(raw, scope);
}
