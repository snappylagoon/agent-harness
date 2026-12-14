import { assertNever } from "@agent-harness/client-sdk";

// Folders named in what the person writes (docs/FILES.md, "Folders named in the composer"): a Windows folder path in a paste or in the message about to be
// sent is given to the model's file tools through the mechanism that already exists (Folders you add for a chat, a repo for a project), after the host has
// said it is a folder, and the composer says so with a way back. Everything here is pure: the detection, the machine of one path and the order of the work.
// The wiring to the client is `useFolderPaths.ts`, the notices are drawn by `FolderPathNotices.tsx`.

// ── detection ───────────────────────────────────────────────────────────────────────────────────────────────────────

const PATH_START = String.raw`(?:[A-Za-z]:[\\/]|\\\\[^\s\\/"'<>|?*]+[\\/])`;
const QUOTED = new RegExp(String.raw`(["'\`])\s*(${PATH_START}[^"'\`\r\n]*?)\s*\1`, "g");
const BARE = new RegExp(String.raw`(?<![\w\\/:.])${PATH_START}[^\s"'\`<>|?*]*`, "g");
const FULL = new RegExp(`^${PATH_START}`);
const TRAILING = /[.,;:!)\]}\\/]+$/;

/** The path without a closing separator or the punctuation a sentence puts after it; `C:\` keeps its separator (a drive is not given). */
export function cleanPath(raw: string): string {
  const text = raw.trim();
  return /^[A-Za-z]:[\\/]*$/.test(text) ? `${text.slice(0, 2)}\\` : text.replace(TRAILING, "");
}

/** Whether a path is a whole drive (`C:\`) or a whole share's root (`\\server`): never given. */
const isRoot = (path: string): boolean => /^[A-Za-z]:\\?$/.test(path) || /^\\\\[^\\/]+$/.test(path);

/**
 * The absolute Windows paths (a drive or a UNC share) written in `text`, quoted or not, in order, each once. A quoted path may hold spaces; a bare one ends at a space or
 * a quote. Whether one is a folder, a file or nothing is the host's to say. Drive roots and URLs are not paths here.
 */
export function pathsIn(text: string): readonly string[] {
  const found: { readonly at: number; readonly path: string }[] = [];
  let rest = text;
  for (const match of text.matchAll(QUOTED)) {
    const path = cleanPath(match[2] ?? "");
    if (FULL.test(path)) {
      found.push({ at: match.index ?? 0, path });
    }
    // blank the quoted part so its inside is not read again as a bare path
    rest = rest.replace(match[0], " ".repeat(match[0].length));
  }
  for (const match of rest.matchAll(BARE)) {
    found.push({ at: match.index ?? 0, path: cleanPath(match[0]) });
  }
  const seen = new Set<string>();
  return found
    .sort((one, other) => one.at - other.at)
    .map((entry) => entry.path)
    .filter((path) => !isRoot(path) && !seen.has(keyOf(path)) && seen.add(keyOf(path)));
}

/** The comparison key of a path: Windows paths are case-blind, `/` and `\` are the same and a closing separator does not count. */
export function keyOf(path: string): string {
  return path.replace(/\//g, "\\").replace(/\\+$/, "").toLowerCase();
}

/** Whether `path` is `folder` or inside it. */
export function isInside(path: string, folder: string): boolean {
  const child = keyOf(path);
  const parent = keyOf(folder);
  return child === parent || child.startsWith(`${parent}\\`);
}

// ── the machine of one path ─────────────────────────────────────────────────────────────────────────────────────────

export const PathPhase = {
  Detected: "detected",
  Checking: "checking",
  Added: "added",
  Refused: "refused",
  AlreadyLinked: "already_linked",
  NotAFolder: "not_a_folder",
  /** The person took the folder back out; a paste of the path again asks anew, the message being sent does not. */
  Undone: "undone",
} as const;
export type PathPhase = (typeof PathPhase)[keyof typeof PathPhase];

/** Where a folder is given: the chat's own list (Folders you add: `workspace.folders.*`) or a project's repos (`projects.repos.*`). */
export const LinkScopeKind = { Workspace: "workspace", Project: "project" } as const;
export type LinkScope = { readonly kind: typeof LinkScopeKind.Workspace } | { readonly kind: typeof LinkScopeKind.Project; readonly projectId: string };

/** What takes an added folder back out. */
export type UndoRef = { readonly scope: LinkScope; readonly path: string; readonly repoId?: string };

type Common = { readonly path: string; /** The person closed the notice. */ readonly dismissed: boolean };
export type PathNotice =
  | (Common & { readonly phase: typeof PathPhase.Detected | typeof PathPhase.Checking | typeof PathPhase.AlreadyLinked | typeof PathPhase.NotAFolder | typeof PathPhase.Undone })
  | (Common & { readonly phase: typeof PathPhase.Added; readonly undo: UndoRef; /** Why the last undo failed. */ readonly problem: string | null })
  | (Common & { readonly phase: typeof PathPhase.Refused; readonly message: string });

/** How a check ended. */
export type Outcome =
  | { readonly phase: typeof PathPhase.Added; readonly undo: UndoRef }
  | { readonly phase: typeof PathPhase.Refused; readonly message: string }
  | { readonly phase: typeof PathPhase.AlreadyLinked | typeof PathPhase.NotAFolder };

export const PathEventType = { Detected: "detected", Started: "started", Settled: "settled", Dismissed: "dismissed", Undone: "undone", UndoFailed: "undo_failed", Reset: "reset" } as const;
export type PathEvent =
  | { readonly type: typeof PathEventType.Detected; readonly path: string }
  | { readonly type: typeof PathEventType.Started; readonly path: string }
  | { readonly type: typeof PathEventType.Settled; readonly path: string; readonly outcome: Outcome }
  | { readonly type: typeof PathEventType.Dismissed; readonly path: string }
  | { readonly type: typeof PathEventType.Undone; readonly path: string }
  | { readonly type: typeof PathEventType.UndoFailed; readonly path: string; readonly message: string }
  | { readonly type: typeof PathEventType.Reset };

export type PathNotices = readonly PathNotice[];

const fresh = (path: string): PathNotice => ({ phase: PathPhase.Detected, path, dismissed: false });

function step(notice: PathNotice, event: PathEvent): PathNotice {
  switch (event.type) {
    case PathEventType.Detected:
      // a path written again after it was taken back out is asked anew; any other phase already has its answer or is on its way
      return notice.phase === PathPhase.Undone ? fresh(notice.path) : notice;
    case PathEventType.Started:
      return notice.phase === PathPhase.Detected ? { ...notice, phase: PathPhase.Checking } : notice;
    case PathEventType.Settled: {
      // an outcome that arrives when the path is not being checked is stale (the composer was reset, the path was taken back): it changes nothing
      if (notice.phase !== PathPhase.Checking) {
        return notice;
      }
      const outcome = event.outcome;
      switch (outcome.phase) {
        case PathPhase.Added:
          return { phase: PathPhase.Added, path: notice.path, dismissed: false, undo: outcome.undo, problem: null };
        case PathPhase.Refused:
          return { phase: PathPhase.Refused, path: notice.path, dismissed: false, message: outcome.message };
        case PathPhase.AlreadyLinked:
        case PathPhase.NotAFolder:
          return { phase: outcome.phase, path: notice.path, dismissed: true };
        default:
          return assertNever(outcome, "outcome");
      }
    }
    case PathEventType.Dismissed:
      return { ...notice, dismissed: true };
    case PathEventType.Undone:
      return notice.phase === PathPhase.Added ? { phase: PathPhase.Undone, path: notice.path, dismissed: true } : notice;
    case PathEventType.UndoFailed:
      return notice.phase === PathPhase.Added ? { ...notice, problem: event.message } : notice;
    case PathEventType.Reset:
      return notice;
    default:
      return assertNever(event, "path event");
  }
}

/** One step of the list of notices: one entry per path (by `keyOf`), in the order they were written. */
export function reduceNotices(notices: PathNotices, event: PathEvent): PathNotices {
  if (event.type === PathEventType.Reset) {
    return [];
  }
  const key = keyOf(event.path);
  const known = notices.some((notice) => keyOf(notice.path) === key);
  if (!known) {
    return event.type === PathEventType.Detected ? [...notices, fresh(event.path)] : notices;
  }
  return notices.map((notice) => (keyOf(notice.path) === key ? step(notice, event) : notice));
}

/** The notices the composer draws: the folders added (with their way back) and the refusals, until the person closes them. */
export const visibleNotices = (notices: PathNotices): PathNotices => notices.filter((notice) => !notice.dismissed && (notice.phase === PathPhase.Added || notice.phase === PathPhase.Refused));

/**
 * The paths of `text` to look at now: those nobody has looked at in this composer and, when the person pasted them (`pasted`), those they took back out before.
 * The message being sent passes `pasted: false`, so a folder taken back is not given again behind the person's back.
 */
export const pathsToCheck = (notices: PathNotices, text: string, pasted: boolean): readonly string[] =>
  pathsIn(text).filter((path) => {
    const known = notices.find((notice) => keyOf(notice.path) === keyOf(path));
    return known === undefined || (pasted && known.phase === PathPhase.Undone);
  });

// ── the work ────────────────────────────────────────────────────────────────────────────────────────────────────────

/** What the host does for the composer (`useFolderPaths` builds it from the client; a test gives a fake). */
export type FolderLinker = {
  /** The folders the scope can reach already (its list, its repos), as paths. */
  linked(scope: LinkScope): Promise<readonly string[]>;
  /** Give the scope the folder. The host checks it is a folder: a refusal throws an error with a `code` and a `message`. */
  add(scope: LinkScope, path: string): Promise<UndoRef>;
  /** Take back what `add` gave. */
  remove(undo: UndoRef): Promise<void>;
};

/** The wire codes of a refused add: the path is not a folder that exists, or the scope holds it already. */
const INVALID_CODES: readonly string[] = ["workspace_folder_invalid", "project_path_invalid"];
const DUPLICATE_CODES: readonly string[] = ["project_repo_duplicate"];
const NOT_FOLDER_WORDS = /is not a folder|is not an absolute|does not exist|no such/i;

const errorText = (error: unknown): { readonly code: string; readonly message: string } => {
  const entry = error as { readonly code?: unknown; readonly message?: unknown } | null;
  return { code: typeof entry?.code === "string" ? entry.code : "", message: typeof entry?.message === "string" && entry.message !== "" ? entry.message : "The folder could not be added." };
};

/** How a refused add ends: a path that is not a folder (a file, a missing path) is not news; a duplicate is already there; anything else is said. */
export function outcomeOfError(error: unknown): Outcome {
  const { code, message } = errorText(error);
  if (DUPLICATE_CODES.includes(code)) {
    return { phase: PathPhase.AlreadyLinked };
  }
  if (INVALID_CODES.includes(code) && NOT_FOLDER_WORDS.test(message)) {
    return { phase: PathPhase.NotAFolder };
  }
  return { phase: PathPhase.Refused, message };
}

/**
 * Check and give one path: Started, then Settled with how it ended. A path inside a folder the scope reaches already is `already_linked` without asking the host to add anything
 * (an add of a folder given before would only restate it). Never throws: a failure is the `refused` outcome.
 */
export async function linkPath(linker: FolderLinker, scope: LinkScope, path: string, emit: (event: PathEvent) => void): Promise<Outcome> {
  emit({ type: PathEventType.Started, path });
  let outcome: Outcome;
  try {
    const reached = await linker.linked(scope);
    outcome = reached.some((folder) => isInside(path, folder)) ? { phase: PathPhase.AlreadyLinked } : { phase: PathPhase.Added, undo: await linker.add(scope, path) };
  } catch (error) {
    outcome = outcomeOfError(error);
  }
  emit({ type: PathEventType.Settled, path, outcome });
  return outcome;
}

/** Give each path in turn (one at a time: the second may lie inside the first). */
export async function linkPaths(linker: FolderLinker, scope: LinkScope, paths: readonly string[], emit: (event: PathEvent) => void): Promise<void> {
  for (const path of paths) {
    emit({ type: PathEventType.Detected, path });
    await linkPath(linker, scope, path, emit);
  }
}

/** Take an added folder back out; a failure is `undo_failed` and the notice stays. */
export async function undoPath(linker: FolderLinker, undo: UndoRef, emit: (event: PathEvent) => void): Promise<void> {
  try {
    await linker.remove(undo);
    emit({ type: PathEventType.Undone, path: undo.path });
  } catch (error) {
    emit({ type: PathEventType.UndoFailed, path: undo.path, message: errorText(error).message });
  }
}
