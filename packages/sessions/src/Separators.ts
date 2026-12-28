
import { z } from "zod";
import type { Session, SessionTurn } from "./records";
import type { ISessionUnitOfWork } from "./repositories/UnitOfWork";

export const SeparatorKind = {
  SettingsChanged: "settings_changed",
  DayGap: "day_gap",
  Branched: "branched",
  FolderAdded: "folder_added",
  BranchChanged: "branch_changed",
  Compacted: "compacted",
} as const;
export type SeparatorKind = (typeof SeparatorKind)[keyof typeof SeparatorKind];

const change = z.strictObject({ from: z.string().nullable(), to: z.string().nullable() });

export const TurnSeparatorSchema = z.discriminatedUnion("kind", [
  z.strictObject({
    kind: z.literal(SeparatorKind.SettingsChanged),
    model: change.nullable().default(null),
    reasoning: change.nullable().default(null),
    harness: change.nullable().default(null),
  }),
  z.strictObject({
    kind: z.literal(SeparatorKind.DayGap),
    fromDay: z.string(),
    toDay: z.string(),
    days: z.number().int().min(1),
  }),
  z.strictObject({
    kind: z.literal(SeparatorKind.Branched),
    sessionId: z.string(),
    timelineId: z.string(),
    messageId: z.string(),
  }),
  z.strictObject({ kind: z.literal(SeparatorKind.FolderAdded), path: z.string(), branch: z.string().nullable() }),
  z.strictObject({ kind: z.literal(SeparatorKind.BranchChanged), path: z.string(), from: z.string().nullable(), to: z.string().nullable() }),
  z.strictObject({
    kind: z.literal(SeparatorKind.Compacted),
    summaryId: z.string().nullable().default(null),
    summaryMessageId: z.string().nullable().default(null),
    revision: z.number().int().min(1).nullable().default(null),
    turnsCovered: z.number().int().min(0).default(0),
    tokensBefore: z.number().int().min(0).nullable().default(null),
    tokensAfter: z.number().int().min(0).nullable().default(null),
    trigger: z.enum(["tokens", "manual"]).default("tokens"),
    placement: z.enum(["before", "during", "after"]).default("before"),
    /** Why the pass stayed over the trigger; absent when it fitted. */
    failureReason: z.string().optional(),
  }),
]);
export type TurnSeparator = z.infer<typeof TurnSeparatorSchema>;

export function calendarDay(at: Date, timeZone: string): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone, year: "numeric", month: "2-digit", day: "2-digit" }).format(at);
}

const MS_PER_DAY = 86_400_000;

export function daysBetween(fromDay: string, toDay: string): number {
  return Math.round((Date.parse(`${toDay}T00:00:00Z`) - Date.parse(`${fromDay}T00:00:00Z`)) / MS_PER_DAY);
}

export type WorkspaceFolderFact = { readonly path: string; readonly branch: string | null };

export interface IWorkspaceProbe {
  folders(sessionId: string, uow?: ISessionUnitOfWork): Promise<readonly WorkspaceFolderFact[] | null>;
}

const FolderFactSchema = z.strictObject({ path: z.string(), branch: z.string().nullable() });

export function workspaceOfTurn(turn: SessionTurn): readonly WorkspaceFolderFact[] | null {
  const stored = turn.snapshot["workspace"];
  if (!Array.isArray(stored)) {
    return null;
  }
  return stored.flatMap((entry) => {
    const parsed = FolderFactSchema.safeParse(entry);
    return parsed.success ? [parsed.data] : [];
  });
}

export function folderKey(path: string): string {
  const slashed = path.replace(/\\/g, "/").replace(/\/+$/, "");
  return /^[A-Za-z]:/.test(slashed) ? slashed.toLowerCase() : slashed;
}

export function workspaceSeparators(previous: readonly WorkspaceFolderFact[], now: readonly WorkspaceFolderFact[]): TurnSeparator[] {
  const before = new Map(previous.map((folder) => [folderKey(folder.path), folder]));
  return now.flatMap((folder): TurnSeparator[] => {
    const was = before.get(folderKey(folder.path));
    if (was === undefined) {
      return [{ kind: SeparatorKind.FolderAdded, path: folder.path, branch: folder.branch }];
    }
    return was.branch === folder.branch ? [] : [{ kind: SeparatorKind.BranchChanged, path: folder.path, from: was.branch, to: folder.branch }];
  });
}

export type SeparatorFacts = {
  readonly model: string | null;
  readonly reasoning: string | null;
  readonly harness?: string | null;
  readonly arrivedAt: Date | null;
  readonly folders?: readonly WorkspaceFolderFact[] | null;
};

export function reasoningOf(settings: unknown): string | null {
  const text = (settings as { generation?: { text?: { reasoning?: unknown } } } | null | undefined)?.generation?.text;
  return typeof text?.reasoning === "string" ? text.reasoning : null;
}

export function factsOfTurn(turn: SessionTurn): SeparatorFacts {
  const queued = turn.request["queuedAt"];
  const queuedAt = queued instanceof Date ? queued : typeof queued === "string" ? new Date(queued) : null;
  return { model: turn.model, reasoning: reasoningOf(turn.snapshot["settings"]), harness: turn.harness, arrivedAt: queuedAt ?? turn.startedAt, folders: workspaceOfTurn(turn) };
}

export function separatorsFor(
  previous: SeparatorFacts | null,
  now: SeparatorFacts,
  branchedFrom: { readonly sessionId: string; readonly timelineId: string; readonly messageId: string } | null,
  timeZone: string,
): TurnSeparator[] {
  const out: TurnSeparator[] = [];
  if (branchedFrom !== null) {
    out.push({ kind: SeparatorKind.Branched, ...branchedFrom });
  }
  if (previous === null) {
    return out;
  }
  if (previous.arrivedAt !== null && now.arrivedAt !== null) {
    const fromDay = calendarDay(previous.arrivedAt, timeZone);
    const toDay = calendarDay(now.arrivedAt, timeZone);
    const days = daysBetween(fromDay, toDay);
    if (days >= 1) {
      out.push({ kind: SeparatorKind.DayGap, fromDay, toDay, days });
    }
  }
  const model = previous.model !== null && now.model !== null && previous.model !== now.model;
  const reasoning = previous.reasoning !== now.reasoning;
  const harness = previous.harness != null && now.harness != null && previous.harness !== now.harness;
  if (model || reasoning || harness) {
    out.push({
      kind: SeparatorKind.SettingsChanged,
      model: model ? { from: previous.model, to: now.model } : null,
      reasoning: reasoning ? { from: previous.reasoning, to: now.reasoning } : null,
      harness: harness ? { from: previous.harness ?? null, to: now.harness ?? null } : null,
    });
  }
  if (previous.folders !== undefined && previous.folders !== null && now.folders !== undefined && now.folders !== null) {
    out.push(...workspaceSeparators(previous.folders, now.folders));
  }
  return out;
}

export function separatorsOfTurn(turn: SessionTurn): TurnSeparator[] {
  const stored = turn.snapshot["separators"];
  if (!Array.isArray(stored)) {
    return [];
  }
  return stored.flatMap((entry) => {
    const parsed = TurnSeparatorSchema.safeParse(entry);
    return parsed.success ? [parsed.data] : [];
  });
}

export function appendTurnSeparator(turn: SessionTurn, separator: TurnSeparator): TurnSeparator[] {
  const next = [...separatorsOfTurn(turn), separator];
  turn.snapshot = { ...turn.snapshot, separators: next };
  return next;
}

export function factsOfLast(turns: readonly SessionTurn[]): SeparatorFacts | null {
  const last = turns.findLast((turn) => turn.model !== null);
  return last === undefined ? null : factsOfTurn(last);
}

const BranchedFromSchema = z.strictObject({ sessionId: z.string(), timelineId: z.string(), messageId: z.string() });
export type BranchedFrom = z.infer<typeof BranchedFromSchema>;

export function branchedFromOf(session: Session, previous: readonly SessionTurn[]): BranchedFrom | null {
  const last = previous.at(-1);
  if (session.forkedFromSessionId === null || last === undefined || previous.some((turn) => turn.originTurnId === null)) {
    return null;
  }
  const parsed = BranchedFromSchema.safeParse(last.snapshot["branched_from"]);
  return parsed.success ? parsed.data : null;
}

export function describeSeparator(separator: TurnSeparator): string {
  if (separator.kind === SeparatorKind.Branched) {
    return `branched from session ${separator.sessionId}, timeline ${separator.timelineId}, at message ${separator.messageId}`;
  }
  if (separator.kind === SeparatorKind.FolderAdded) {
    return `folder added: ${separator.path} (branch ${separator.branch ?? "none"})`;
  }
  if (separator.kind === SeparatorKind.BranchChanged) {
    return `branch changed in ${separator.path}: ${separator.from ?? "none"} to ${separator.to ?? "none"}`;
  }
  if (separator.kind === SeparatorKind.DayGap) {
    return separator.days === 1
      ? `next day: ${separator.fromDay} to ${separator.toDay}`
      : `${separator.days} days later: ${separator.fromDay} to ${separator.toDay}`;
  }
  if (separator.kind === SeparatorKind.Compacted) {
    const parts = ["context compacted"];
    if (separator.tokensBefore !== null && separator.tokensAfter !== null) {
      parts.push(`${separator.tokensBefore} -> ${separator.tokensAfter} tokens`);
    } else if (separator.revision !== null) {
      parts.push(`revision ${separator.revision}`);
    }
    if (separator.turnsCovered > 0) {
      parts.push(separator.turnsCovered === 1 ? "1 turn" : `${separator.turnsCovered} turns`);
    }
    return parts.join(", ");
  }
  const parts: string[] = [];
  if (separator.harness !== null) {
    parts.push(`harness changed from ${separator.harness.from ?? "none"} to ${separator.harness.to ?? "none"}`);
  }
  if (separator.model !== null) {
    parts.push(`model changed from ${separator.model.from ?? "none"} to ${separator.model.to ?? "none"}`);
  }
  if (separator.reasoning !== null) {
    parts.push(`reasoning changed from ${separator.reasoning.from ?? "default"} to ${separator.reasoning.to ?? "default"}`);
  }
  return parts.join(", ");
}
