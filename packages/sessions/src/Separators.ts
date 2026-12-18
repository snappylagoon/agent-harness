/**
 * Separators: what a reader of a session is told between two turns of one timeline, because something changed.
 *
 * Five kinds, each decided once, when a turn starts, from stored facts only:
 *
 * - `settings_changed`: the turn runs with another model, or another reasoning effort, than the timeline's previous turn
 *   (their `turn.model` and the settings snapshot, `generation.text.reasoning`). One separator carries both changes.
 * - `day_gap`: the turn's message arrived on another calendar day than the previous turn's. A **calendar day is a day of
 *   the host's local calendar** (`IClock.timeZone`, else the machine's own zone: a person's midnight, DST included), as
 *   `YYYY-MM-DD`; a manual clock names its zone (default UTC), so a test is exact. `days` counts the midnights between the
 *   two days (1 for the next day); two messages a minute apart across local midnight are one day apart.
 * - `branched`: the first turn a session runs itself after it was branched from a message of another session. The branch
 *   (`branchFromMessage`) writes where it came from on its last copied turn (`snapshot.branched_from`).
 *
 * - `folder_added`: a git folder the session reaches now that its previous turn did not (`path`, with its `branch`).
 * - `branch_changed`: the same folder is on another branch (or a detached head: `null`) than at the previous turn.
 *   Both are decided from `snapshot.workspace` (`[{ path, branch }]`, written on every turn) against what the host's
 *   workspace probe (`IWorkspaceProbe`, a seam: this package imports nothing of the host) reads now. A folder that went
 *   away, a folder git cannot read, and a turn with no record before it tell nothing.
 *
 * A separator is never part of the conversation: it is not a message, never enters the context handed to a model, and
 * never counts tokens. It is written on the turn's snapshot (`snapshot.separators`, so the turn view of a transcript reads
 * it back, and a retry of the turn does not decide again), and told in the trace as `turn.separator`.
 */

import { z } from "zod";
import type { Session, SessionTurn } from "./records";
import type { ISessionUnitOfWork } from "./repositories/UnitOfWork";

export const SeparatorKind = {
  SettingsChanged: "settings_changed",
  DayGap: "day_gap",
  Branched: "branched",
  FolderAdded: "folder_added",
  BranchChanged: "branch_changed",
} as const;
export type SeparatorKind = (typeof SeparatorKind)[keyof typeof SeparatorKind];

const change = z.strictObject({ from: z.string().nullable(), to: z.string().nullable() });

export const TurnSeparatorSchema = z.discriminatedUnion("kind", [
  z.strictObject({
    kind: z.literal(SeparatorKind.SettingsChanged),
    model: change.nullable().default(null),
    reasoning: change.nullable().default(null),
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
]);
export type TurnSeparator = z.infer<typeof TurnSeparatorSchema>;

/** The calendar day of an instant in `timeZone` (an IANA name; DST is the zone's): `YYYY-MM-DD`. */
export function calendarDay(at: Date, timeZone: string): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone, year: "numeric", month: "2-digit", day: "2-digit" }).format(at);
}

const MS_PER_DAY = 86_400_000;

/** Whole calendar days from one `YYYY-MM-DD` to another (negative when it goes back). */
export function daysBetween(fromDay: string, toDay: string): number {
  return Math.round((Date.parse(`${toDay}T00:00:00Z`) - Date.parse(`${fromDay}T00:00:00Z`)) / MS_PER_DAY);
}

/** One git folder of a session at a turn's start: where it is and the branch it is on (null: a detached head). */
export type WorkspaceFolderFact = { readonly path: string; readonly branch: string | null };

/** What the host's workspace probe is asked: the git folders a session reaches, with their branches. It never throws: null when it could not read at all; a folder git cannot read is left out. */
export interface IWorkspaceProbe {
  /** `uow` is the unit the caller holds: read the database through it, never open another (a store with one connection would wait for its own lease). */
  folders(sessionId: string, uow?: ISessionUnitOfWork): Promise<readonly WorkspaceFolderFact[] | null>;
}

const FolderFactSchema = z.strictObject({ path: z.string(), branch: z.string().nullable() });

/** The folders recorded on a turn's snapshot; null when it has none (a turn from before, or a session with no probe). */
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

/** A path as a key: slashes forward, no trailing slash, and the case folded on a drive path (Windows paths ignore it). */
export function folderKey(path: string): string {
  const slashed = path.replace(/\\/g, "/").replace(/\/+$/, "");
  return /^[A-Za-z]:/.test(slashed) ? slashed.toLowerCase() : slashed;
}

/** What a turn's start tells of its folders against the previous turn's record: a folder new to it, a branch that moved. */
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

/** What the stored turn says about itself, as `separatorsFor` reads the previous turn. */
export type SeparatorFacts = {
  readonly model: string | null;
  readonly reasoning: string | null;
  readonly arrivedAt: Date | null;
  /** The git folders and their branches (`snapshot.workspace`); null or left out: not known. */
  readonly folders?: readonly WorkspaceFolderFact[] | null;
};

export function reasoningOf(settings: unknown): string | null {
  const text = (settings as { generation?: { text?: { reasoning?: unknown } } } | null | undefined)?.generation?.text;
  return typeof text?.reasoning === "string" ? text.reasoning : null;
}

/** The facts of a stored turn: its model, its reasoning (from the settings it ran with) and when its message arrived. */
export function factsOfTurn(turn: SessionTurn): SeparatorFacts {
  const queued = turn.request["queuedAt"];
  const queuedAt = queued instanceof Date ? queued : typeof queued === "string" ? new Date(queued) : null;
  return { model: turn.model, reasoning: reasoningOf(turn.snapshot["settings"]), arrivedAt: queuedAt ?? turn.startedAt, folders: workspaceOfTurn(turn) };
}

/** The separators of a turn that comes after `previous` (null: it is the first), in the order a reader meets them. */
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
  if (model || reasoning) {
    out.push({
      kind: SeparatorKind.SettingsChanged,
      model: model ? { from: previous.model, to: now.model } : null,
      reasoning: reasoning ? { from: previous.reasoning, to: now.reasoning } : null,
    });
  }
  if (previous.folders !== undefined && previous.folders !== null && now.folders !== undefined && now.folders !== null) {
    out.push(...workspaceSeparators(previous.folders, now.folders));
  }
  return out;
}

/** The separators stored on a turn's snapshot (an unreadable entry is dropped, never an error: it is only a label). */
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

/** The facts of the latest turn of `turns` that ran (it has a model); null when none did. */
export function factsOfLast(turns: readonly SessionTurn[]): SeparatorFacts | null {
  const last = turns.findLast((turn) => turn.model !== null);
  return last === undefined ? null : factsOfTurn(last);
}

const BranchedFromSchema = z.strictObject({ sessionId: z.string(), timelineId: z.string(), messageId: z.string() });
export type BranchedFrom = z.infer<typeof BranchedFromSchema>;

/**
 * Where the session was branched from, when this is the first turn it runs itself: every turn before it is a copy
 * (`originTurnId` set) and the last one says (`snapshot.branched_from`, written by `branchFromMessage`).
 */
export function branchedFromOf(session: Session, previous: readonly SessionTurn[]): BranchedFrom | null {
  const last = previous.at(-1);
  if (session.forkedFromSessionId === null || last === undefined || previous.some((turn) => turn.originTurnId === null)) {
    return null;
  }
  const parsed = BranchedFromSchema.safeParse(last.snapshot["branched_from"]);
  return parsed.success ? parsed.data : null;
}

/** A separator in words, for a trace line (a client draws its own, with its own names for models). */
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
  const parts: string[] = [];
  if (separator.model !== null) {
    parts.push(`model changed from ${separator.model.from ?? "none"} to ${separator.model.to ?? "none"}`);
  }
  if (separator.reasoning !== null) {
    parts.push(`reasoning changed from ${separator.reasoning.from ?? "default"} to ${separator.reasoning.to ?? "default"}`);
  }
  return parts.join(", ");
}
