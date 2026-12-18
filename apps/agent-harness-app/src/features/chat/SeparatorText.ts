import { WorkspaceSeparatorKind } from "../../feed/Reducer";
import type { TurnSeparator } from "../../feed/Reducer";
import { effortLabel } from "./Models";

// The words of a separator: what changed between two turns. The data is the engine's (`TurnSeparator`, stored on the turn and told in the
// feed as `turn.separator`); the wording and the names of models are this client's. A day is a `YYYY-MM-DD` of the host's local calendar, written out here without a zone.

const DAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"] as const;
const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"] as const;

/** `2026-12-05` as "Saturday 5 December 2026"; the text itself when it is not a day. */
export function dayText(day: string): string {
  const at = new Date(`${day}T00:00:00Z`);
  return Number.isNaN(at.getTime()) ? day : `${DAYS[at.getUTCDay()]} ${at.getUTCDate()} ${MONTHS[at.getUTCMonth()]} ${at.getUTCFullYear()}`;
}

/** "next day", or "3 days later". */
export const gapText = (days: number): string => (days === 1 ? "next day" : `${days} days later`);

const effortText = (effort: string | null): string => (effort === null ? "the model's own level" : effortLabel(effort));

const branchText = (branch: string | null): string => branch ?? "detached";

/** The label of a divider, as one line; a branch is drawn by its own component (it links to the source session). */
export function separatorLabel(separator: TurnSeparator, modelName: (address: string) => string): string {
  if (separator.kind === "day_gap") {
    return `${dayText(separator.toDay)} (${gapText(separator.days)})`;
  }
  if (separator.kind === "settings_changed") {
    const parts: string[] = [];
    if (separator.model !== null) {
      const name = (address: string | null): string => (address === null ? "none" : modelName(address));
      parts.push(`Model changed: ${name(separator.model.from)} to ${name(separator.model.to)}`);
    }
    if (separator.reasoning !== null) {
      parts.push(`Reasoning: ${effortText(separator.reasoning.from)} to ${effortText(separator.reasoning.to)}`);
    }
    return parts.join(" · ");
  }
  if (separator.kind === WorkspaceSeparatorKind.BranchChanged) {
    return `Branch changed: ${branchText(separator.from)} to ${branchText(separator.to)}`;
  }
  if (separator.kind === WorkspaceSeparatorKind.FolderAdded) {
    return separator.branch === null ? `Folder added: ${separator.path}` : `Folder added: ${separator.path} (${separator.branch})`;
  }
  return "Branched from another session";
}
