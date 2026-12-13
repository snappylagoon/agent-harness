import type { MethodResult } from "@agent-harness/client-sdk";

// The pure part of the Skills tab of the settings screen (docs/MARKETPLACE.md, "The app"): how the skills in use are grouped, what a person reads before
// trusting something that brings in code, and the words for scopes and kinds.

export type MarketplaceState = MethodResult<"marketplace.list">;
export type Contents = MethodResult<"marketplace.inspect">["contents"];
export type SkillRow = MethodResult<"skills.list">["items"][number];
export type InstallScope = MarketplaceState["scopes"][number];

/** What a person can add in one box: a marketplace (a catalogue of plugins) or a repository that is a tree of skills. A plugin is installed from the list of a marketplace. */
export type AddKind = "marketplace" | "skills";

export const ADD_KIND: readonly { readonly value: AddKind; readonly label: string; readonly help: string }[] = [
  { value: "marketplace", label: "Marketplace", help: "A catalogue of plugins: a GitHub repository (owner/repo), a git URL or a folder with a marketplace.json. Adding it installs nothing." },
  {
    value: "skills",
    label: "Repository, folder or zip",
    help: "A GitHub repository (owner/repo), a git URL, or a folder or .zip file that is a tree of SKILL.md folders. A path is read on the engine's machine: to send a zip or a folder from this one, choose it below. Its skills load as <name>:<skill>.",
  },
];

export const SCOPE_LABEL: Readonly<Record<InstallScope, string>> = {
  user: "Just me, in every project",
  project: "This project, shared in its repository",
  local: "This project, only on this machine",
};

/** The heading of the group a skill is listed under: the bundle that brought it (`bundle:skill`), or the host's own. */
export const BUILT_IN_GROUP = "Mounted by the host";

export function groupOf(skill: Pick<SkillRow, "name">): string {
  const cut = skill.name.indexOf(":");
  return cut <= 0 ? BUILT_IN_GROUP : skill.name.slice(0, cut);
}

/** The skills in use by group, the host's own first, then the bundles by name; each group's skills by name. */
export function groupSkills<T extends Pick<SkillRow, "name">>(skills: readonly T[]): { readonly group: string; readonly skills: readonly T[] }[] {
  const groups = new Map<string, T[]>();
  for (const skill of skills) {
    groups.set(groupOf(skill), [...(groups.get(groupOf(skill)) ?? []), skill]);
  }
  return [...groups.entries()]
    .sort(([a], [b]) => (a === BUILT_IN_GROUP ? -1 : b === BUILT_IN_GROUP ? 1 : a.localeCompare(b)))
    .map(([group, rows]) => ({ group, skills: [...rows].sort((a, b) => a.name.localeCompare(b.name)) }));
}

/** What a bundle ships that this harness does not load. */
export function notLoaded(contents: Pick<Contents, "hooks" | "mcp" | "apps">): string[] {
  return [contents.hooks ? "hooks" : "", contents.mcp ? "MCP servers" : "", contents.apps ? "apps" : ""].filter((one) => one !== "");
}

const count = (n: number, one: string, many = `${one}s`): string => `${n} ${n === 1 ? one : many}`;

/** The lines a person reads before they trust it: what it brings, what could run, what is left out. */
export function trustLines(contents: Pick<Contents, "skills" | "commands" | "scripts" | "hooks" | "mcp" | "apps" | "agents">): string[] {
  const lines = [`${count(contents.skills, "skill")} and ${count(contents.commands, "command")}.`];
  for (const agent of contents.agents) {
    const needs = [agent.skills.length === 0 ? "" : `skills ${agent.skills.join(", ")}`, agent.mcp.length === 0 ? "" : `MCP servers ${agent.mcp.join(", ")} (they arrive off)`].filter((one) => one !== "");
    lines.push(`Agent ${agent.name}${agent.description === "" ? "" : `: ${agent.description}`}${needs.length === 0 ? "" : `. Uses ${needs.join("; ")}`}.`);
  }
  if (contents.scripts.length > 0) {
    lines.push(`${count(contents.scripts.length, "script file")} that a skill could tell the model to run: ${contents.scripts.slice(0, 5).join(", ")}${contents.scripts.length > 5 ? ", ..." : ""}.`);
  }
  const unused = notLoaded(contents);
  if (unused.length > 0) {
    lines.push(`Also ships ${unused.join(", ")}, which this harness does not load.`);
  }
  return lines;
}

/** The button stays off until something is typed (a folder path may hold spaces: the engine says whether it is a source). */
export const looksLikeSource = (text: string): boolean => text.trim() !== "";

/** The name of a user copy of a skill: the skill's own part of a `bundle:skill` name, made unique among `taken` with a `-copy` suffix. */
export function copyNameOf(name: string, taken: readonly string[]): string {
  const base = name.slice(name.lastIndexOf(":") + 1);
  if (!taken.includes(base)) {
    return base;
  }
  for (let at = 1; ; at += 1) {
    const next = at === 1 ? `${base}-copy` : `${base}-copy-${at}`;
    if (!taken.includes(next)) {
      return next;
    }
  }
}

/** The SKILL.md of a copy: the front matter a skill needs, then the instructions as the host showed them. */
export const skillMdOf = (name: string, description: string, body: string): string => `---\nname: ${name}\ndescription: ${JSON.stringify(description)}\n---\n\n${body}\n`;
