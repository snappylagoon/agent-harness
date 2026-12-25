import type { MethodResult } from "@agent-harness/client-sdk";


export type MarketplaceState = MethodResult<"marketplace.list">;
export type Contents = MethodResult<"marketplace.inspect">["contents"];
export type SkillRow = MethodResult<"skills.list">["items"][number];
export type InstallScope = MarketplaceState["scopes"][number];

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

export const BUILT_IN_GROUP = "Mounted by the host";

export function groupOf(skill: Pick<SkillRow, "name">): string {
  const cut = skill.name.indexOf(":");
  return cut <= 0 ? BUILT_IN_GROUP : skill.name.slice(0, cut);
}

export function groupSkills<T extends Pick<SkillRow, "name">>(skills: readonly T[]): { readonly group: string; readonly skills: readonly T[] }[] {
  const groups = new Map<string, T[]>();
  for (const skill of skills) {
    groups.set(groupOf(skill), [...(groups.get(groupOf(skill)) ?? []), skill]);
  }
  return [...groups.entries()]
    .sort(([a], [b]) => (a === BUILT_IN_GROUP ? -1 : b === BUILT_IN_GROUP ? 1 : a.localeCompare(b)))
    .map(([group, rows]) => ({ group, skills: [...rows].sort((a, b) => a.name.localeCompare(b.name)) }));
}

export function notLoaded(contents: Pick<Contents, "hooks" | "mcp" | "apps">): string[] {
  return [contents.hooks ? "hooks" : "", contents.mcp ? "MCP servers" : "", contents.apps ? "apps" : ""].filter((one) => one !== "");
}

const count = (n: number, one: string, many = `${one}s`): string => `${n} ${n === 1 ? one : many}`;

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

export const looksLikeSource = (text: string): boolean => text.trim() !== "";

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

export const skillMdOf = (name: string, description: string, body: string): string => `---\nname: ${name}\ndescription: ${JSON.stringify(description)}\n---\n\n${body}\n`;

export const SKILL_NAME_RULE = /^[a-z][a-z0-9]*(-[a-z0-9]+)*$/;

export type SkillForm = {
  readonly name: string;
  readonly description: string;
  readonly body: string;
};

export const NEW_SKILL: SkillForm = { name: "", description: "", body: "" };

export function checkSkillForm(form: SkillForm, taken: readonly string[] = []): readonly string[] {
  const errors: string[] = [];
  const name = form.name.trim();
  if (name === "") {
    errors.push("Give the skill a name.");
  } else if (!SKILL_NAME_RULE.test(name)) {
    errors.push(`"${name}" is not a skill name: lowercase words joined by single hyphens.`);
  } else if (taken.includes(name)) {
    errors.push(`A skill named $${name} already exists.`);
  }
  if (form.description.trim() === "") {
    errors.push("Give the skill a one-line description.");
  }
  if (form.body.trim() === "") {
    errors.push("The instructions of the skill are empty.");
  }
  return errors;
}

