import { SkillReferenceSource, SkillReferenceStatus } from "../../../../../packages/core/src/SkillReferences";
import { withQuery } from "../../lib/Hash";
import { SETTINGS_PATH, settingsAddress } from "./SettingsNav";


export type BadgeVariant = "secondary" | "outline" | "destructive";

export const WARNING_CLASS = "border-amber-500/60 text-amber-600 dark:text-amber-400";

export function brokenBadge(brokenCount: number): { readonly label: string; readonly title: string } | null {
  return brokenCount <= 0 ? null : { label: String(brokenCount), title: `${brokenCount} ${brokenCount === 1 ? "reference is" : "references are"} not usable` };
}

export const STATUS_VIEW: Readonly<Record<SkillReferenceStatus, { readonly label: string; readonly variant: BadgeVariant; readonly className: string }>> = {
  [SkillReferenceStatus.Found]: { label: "found", variant: "secondary", className: "" },
  [SkillReferenceStatus.Disabled]: { label: "off", variant: "outline", className: "" },
  [SkillReferenceStatus.Missing]: { label: "missing", variant: "destructive", className: "" },
  [SkillReferenceStatus.Ambiguous]: { label: "ambiguous", variant: "outline", className: WARNING_CLASS },
};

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

export const toolLink = (name: string): string => withQuery(SETTINGS_PATH, { tab: "tools", search: name });

export const mcpLink = (): string => settingsAddress("mcp");
