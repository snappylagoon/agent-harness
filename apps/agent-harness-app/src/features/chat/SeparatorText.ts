import { CompactionStatus, WorkspaceSeparatorKind } from "../../feed/Reducer";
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

const tokenText = (tokens: number): string => (tokens >= 1000 ? `${(tokens / 1000).toFixed(1)}k` : String(tokens));

export function compactionLabel(part: { readonly status: string; readonly tokens: number | null; readonly separator: TurnSeparator | null }, modelName: (address: string) => string): string {
  if (part.separator !== null) {
    return separatorLabel(part.separator, modelName);
  }
  if (part.status === CompactionStatus.Running) {
    return part.tokens === null ? "Compacting context…" : `Compacting context · about ${Math.max(1, Math.round(part.tokens / 1000))}k tokens`;
  }
  return part.status === CompactionStatus.Failed ? "Context compaction did not finish" : "Context compacted";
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
    const replaced = separator.replacedTokens ?? null;
    const summary = separator.summaryTokens ?? null;
    if (replaced !== null && summary !== null && replaced > 0) {
      parts.push(`${tokenText(replaced)} → ${tokenText(summary)} tokens`);
    } else if (separator.turnsCovered > 0) {
      parts.push(separator.turnsCovered === 1 ? "1 turn summarised" : `${separator.turnsCovered} turns summarised`);
    } else if (separator.revision !== null) {
      parts.push(`revision ${separator.revision}`);
    }
    return parts.join(" · ");
  }
  return "Branched from another session";
}
