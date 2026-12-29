import { PartStatus, WorkspaceSeparatorKind } from "../../feed/Reducer";
import type { CompactionPart } from "../../feed/Reducer";
import type { TurnSeparator } from "../../feed/Reducer";
import { effortLabel } from "./Models";


const DAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"] as const;
const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"] as const;

export function dayText(day: string): string {
  const at = new Date(`${day}T00:00:00Z`);
  return Number.isNaN(at.getTime()) ? day : `${DAYS[at.getUTCDay()]} ${at.getUTCDate()} ${MONTHS[at.getUTCMonth()]} ${at.getUTCFullYear()}`;
}

export const gapText = (days: number): string => (days === 1 ? "next day" : `${days} days later`);

const effortText = (effort: string | null): string => (effort === null ? "the model's own level" : effortLabel(effort));

const harnessText = (harness: string | null): string => harness ?? "none";

const branchText = (branch: string | null): string => branch ?? "detached";

function formatCompactedTokens(tokens: number): string {
  if (tokens < 1000) {
    return String(tokens);
  }
  const scaled = tokens < 1_000_000 ? ([tokens / 1000, "k"] as const) : ([tokens / 1_000_000, "M"] as const);
  return `${Number(scaled[0].toFixed(1))}${scaled[1]}`;
}

export function compactionLabel(part: CompactionPart, modelName: (address: string) => string): string {
  switch (part.status) {
    case PartStatus.Running:
      return "Compacting context";
    case PartStatus.Failed: {
      const reason = part.error?.message || part.error?.code;
      return reason ? `Context compaction did not finish: ${reason}` : "Context compaction did not finish";
    }
    case PartStatus.Done:
      return part.separator === undefined ? "Context compacted" : separatorLabel(part.separator, modelName);
  }
}

export function separatorLabel(separator: TurnSeparator, modelName: (address: string) => string): string {
  if (separator.kind === "day_gap") {
    return `${dayText(separator.toDay)} (${gapText(separator.days)})`;
  }
  if (separator.kind === "settings_changed") {
    const parts: string[] = [];
    const harness = separator.harness ?? null;
    if (separator.model !== null) {
      const name = (address: string | null): string => (address === null ? "none" : modelName(address));
      const info = `${name(separator.model.from)} to ${name(separator.model.to)}`;
      parts.push(harness === null ? `Model changed: ${info}` : `Harness and model changed: ${harnessText(harness.from)} to ${harnessText(harness.to)} · ${info}`);
    } else if (harness !== null) {
      parts.push(`Harness changed: ${harnessText(harness.from)} to ${harnessText(harness.to)}`);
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
  if (separator.kind === "compacted") {
    const parts = ["Context compacted"];
    const before = separator.tokensBefore ?? null;
    const after = separator.tokensAfter ?? null;
    if (before !== null && after !== null) {
      parts.push(`${formatCompactedTokens(before)} \u2192 ${formatCompactedTokens(after)} tokens`);
    } else if (separator.turnsCovered > 0) {
      parts.push(separator.turnsCovered === 1 ? "1 turn summarised" : `${separator.turnsCovered} turns summarised`);
    } else if (separator.revision !== null) {
      parts.push(`revision ${separator.revision}`);
    }
    return parts.join(" · ");
  }
  return "Branched from another session";
}
