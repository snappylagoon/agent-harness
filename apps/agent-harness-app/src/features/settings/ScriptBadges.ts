
export type ScriptScope = "user" | "project";
export type ScopeBadge = { readonly label: "user" | "workspace"; readonly variant: "secondary" | "outline"; readonly title: string };

const BADGES: Readonly<Record<ScriptScope, ScopeBadge>> = {
  user: { label: "user", variant: "secondary", title: "A script tool of the person, in every workspace" },
  project: { label: "workspace", variant: "outline", title: "A script tool of this workspace" },
};

export function scopeBadge(scope: ScriptScope | null | undefined): ScopeBadge | null {
  return scope === null || scope === undefined ? null : BADGES[scope];
}

export function toolLinkLabel(tool: { readonly linkedSkill?: string | null }): string | null {
  return tool.linkedSkill === null || tool.linkedSkill === undefined || tool.linkedSkill === "" ? null : tool.linkedSkill;
}

export function skillLinkLabels(skill: { readonly linkedTools?: readonly string[] }): readonly string[] {
  return skill.linkedTools ?? [];
}
