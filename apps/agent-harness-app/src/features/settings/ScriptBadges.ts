// The pure part of how a script tool and its linked skill are shown (docs/SCRIPT_TOOLS.md, "Skill link"): the scope badge and the names of the link.
// The host says where a script tool lives (`scope`: for the person, or in the workspace) and which skill it is linked to; any other tool or skill has null and [].

export type ScriptScope = "user" | "project";
export type ScopeBadge = { readonly label: "user" | "workspace"; readonly variant: "secondary" | "outline"; readonly title: string };

const BADGES: Readonly<Record<ScriptScope, ScopeBadge>> = {
  user: { label: "user", variant: "secondary", title: "A script tool of the person, in every workspace" },
  project: { label: "workspace", variant: "outline", title: "A script tool of this workspace" },
};

/** The badge for a script scope; null for a tool or skill with no script scope. */
export function scopeBadge(scope: ScriptScope | null | undefined): ScopeBadge | null {
  return scope === null || scope === undefined ? null : BADGES[scope];
}

/** The skill a script tool is linked to, as a list of zero or one name. */
export function toolLinkLabel(tool: { readonly linkedSkill?: string | null }): string | null {
  return tool.linkedSkill === null || tool.linkedSkill === undefined || tool.linkedSkill === "" ? null : tool.linkedSkill;
}

/** The names of the script tools a skill is linked to; [] for a skill with none. */
export function skillLinkLabels(skill: { readonly linkedTools?: readonly string[] }): readonly string[] {
  return skill.linkedTools ?? [];
}
