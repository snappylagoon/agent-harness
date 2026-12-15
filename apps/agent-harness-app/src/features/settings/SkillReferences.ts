import { SkillReferenceSource, SkillReferenceStatus } from "../../../../../packages/core/src/SkillReferences";
import { withQuery } from "../../lib/Hash";
import { SETTINGS_PATH, settingsAddress } from "./SettingsNav";

// The pure part of how the app shows what a skill refers to (docs/TOOL_GROUPS.md, "Skill references"): the badge of a skill row, the chip of one reference and where
// the chip leads. Everything is derived from the wire statuses and sources.

export type BadgeVariant = "secondary" | "outline" | "destructive";

/** The amber of a warning: the Badge has no such variant, so it is an outline badge with these classes. */
export const WARNING_CLASS = "border-amber-500/60 text-amber-600 dark:text-amber-400";

/** The warning badge of a skill row: none when every reference is usable, else the broken count with its accessible title. */
export function brokenBadge(brokenCount: number): { readonly label: string; readonly title: string } | null {
  return brokenCount <= 0 ? null : { label: String(brokenCount), title: `${brokenCount} ${brokenCount === 1 ? "reference is" : "references are"} not usable` };
}

/** How a status is drawn: its label, the badge variant and extra classes. Keyed by every status, so a new one is a type error here. */
export const STATUS_VIEW: Readonly<Record<SkillReferenceStatus, { readonly label: string; readonly variant: BadgeVariant; readonly className: string }>> = {
  [SkillReferenceStatus.Found]: { label: "found", variant: "secondary", className: "" },
  [SkillReferenceStatus.Disabled]: { label: "off", variant: "outline", className: "" },
  [SkillReferenceStatus.Missing]: { label: "missing", variant: "destructive", className: "" },
  [SkillReferenceStatus.Ambiguous]: { label: "ambiguous", variant: "outline", className: WARNING_CLASS },
};

/** How a source is drawn: a class for its emphasis and a word for the label when the source is worth telling. */
export const SOURCE_VIEW: Readonly<Record<SkillReferenceSource, { readonly className: string; readonly note: string | null }>> = {
  [SkillReferenceSource.Declared]: { className: "", note: null },
  [SkillReferenceSource.Detected]: { className: "border-dashed opacity-70", note: "detected" },
  [SkillReferenceSource.Own]: { className: "", note: "own" },
};

export type ChipView = { readonly label: string; readonly variant: BadgeVariant; readonly className: string; readonly note: string | null };

export function chipView(status: SkillReferenceStatus, source: SkillReferenceSource): ChipView {
  const shown = STATUS_VIEW[status];
  return { label: shown.label, variant: shown.variant, className: `${shown.className} ${SOURCE_VIEW[source].className}`.trim(), note: SOURCE_VIEW[source].note };
}

/** The Tools tab filtered to a tool's name (a missing tool still links: the tab then finds nothing). */
export const toolLink = (name: string): string => withQuery(SETTINGS_PATH, { tab: "tools", search: name });

/** The MCP servers tab. */
export const mcpLink = (): string => settingsAddress("mcp");
