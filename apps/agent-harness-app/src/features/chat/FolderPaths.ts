import { assertNever } from "@agent-harness/client-sdk";



const PATH_START = String.raw`(?:[A-Za-z]:[\\/]|\\\\[^\s\\/"'<>|?*]+[\\/])`;
const QUOTED = new RegExp(String.raw`(["'\`])\s*(${PATH_START}[^"'\`\r\n]*?)\s*\1`, "g");
const BARE = new RegExp(String.raw`(?<![\w\\/:.])${PATH_START}[^\s"'\`<>|?*]*`, "g");
const FULL = new RegExp(`^${PATH_START}`);
const TRAILING = /[.,;:!)\]}\\/]+$/;

export function cleanPath(raw: string): string {
  const text = raw.trim();
  return /^[A-Za-z]:[\\/]*$/.test(text) ? `${text.slice(0, 2)}\\` : text.replace(TRAILING, "");
}

const isRoot = (path: string): boolean => /^[A-Za-z]:\\?$/.test(path) || /^\\\\[^\\/]+$/.test(path);

export function pathsIn(text: string): readonly string[] {
  const found: { readonly at: number; readonly path: string }[] = [];
  let rest = text;
  for (const match of text.matchAll(QUOTED)) {
    const path = cleanPath(match[2] ?? "");
    if (FULL.test(path)) {
      found.push({ at: match.index ?? 0, path });
    }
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

export function keyOf(path: string): string {
  return path.replace(/\//g, "\\").replace(/\\+$/, "").toLowerCase();
}

export function isInside(path: string, folder: string): boolean {
  const child = keyOf(path);
  const parent = keyOf(folder);
  return child === parent || child.startsWith(`${parent}\\`);
}


export const PathPhase = {
  Detected: "detected",
  Checking: "checking",
  Added: "added",
  Refused: "refused",
  AlreadyLinked: "already_linked",
  NotAFolder: "not_a_folder",
  Undone: "undone",
} as const;
export type PathPhase = (typeof PathPhase)[keyof typeof PathPhase];

export const LinkScopeKind = { Workspace: "workspace", Project: "project" } as const;
export type LinkScope = { readonly kind: typeof LinkScopeKind.Workspace } | { readonly kind: typeof LinkScopeKind.Project; readonly projectId: string };

export type UndoRef = { readonly scope: LinkScope; readonly path: string; readonly repoId?: string };

type Common = { readonly path: string;  readonly dismissed: boolean };
export type PathNotice =
  | (Common & { readonly phase: typeof PathPhase.Detected | typeof PathPhase.Checking | typeof PathPhase.AlreadyLinked | typeof PathPhase.NotAFolder | typeof PathPhase.Undone })
  | (Common & { readonly phase: typeof PathPhase.Added; readonly undo: UndoRef;  readonly problem: string | null })
  | (Common & { readonly phase: typeof PathPhase.Refused; readonly message: string });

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
      return notice.phase === PathPhase.Undone ? fresh(notice.path) : notice;
    case PathEventType.Started:
      return notice.phase === PathPhase.Detected ? { ...notice, phase: PathPhase.Checking } : notice;
    case PathEventType.Settled: {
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

export const visibleNotices = (notices: PathNotices): PathNotices => notices.filter((notice) => !notice.dismissed && (notice.phase === PathPhase.Added || notice.phase === PathPhase.Refused));

export const pathsToCheck = (notices: PathNotices, text: string, pasted: boolean): readonly string[] =>
  pathsIn(text).filter((path) => {
    const known = notices.find((notice) => keyOf(notice.path) === keyOf(path));
    return known === undefined || (pasted && known.phase === PathPhase.Undone);
  });


export type FolderLinker = {
  linked(scope: LinkScope): Promise<readonly string[]>;
  add(scope: LinkScope, path: string): Promise<UndoRef>;
  remove(undo: UndoRef): Promise<void>;
};

const INVALID_CODES: readonly string[] = ["workspace_folder_invalid", "project_path_invalid"];
const DUPLICATE_CODES: readonly string[] = ["project_repo_duplicate"];
const NOT_FOLDER_WORDS = /is not a folder|is not an absolute|does not exist|no such/i;

const errorText = (error: unknown): { readonly code: string; readonly message: string } => {
  const entry = error as { readonly code?: unknown; readonly message?: unknown } | null;
  return { code: typeof entry?.code === "string" ? entry.code : "", message: typeof entry?.message === "string" && entry.message !== "" ? entry.message : "The folder could not be added." };
};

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

export async function linkPaths(linker: FolderLinker, scope: LinkScope, paths: readonly string[], emit: (event: PathEvent) => void): Promise<void> {
  for (const path of paths) {
    emit({ type: PathEventType.Detected, path });
    await linkPath(linker, scope, path, emit);
  }
}

export async function undoPath(linker: FolderLinker, undo: UndoRef, emit: (event: PathEvent) => void): Promise<void> {
  try {
    await linker.remove(undo);
    emit({ type: PathEventType.Undone, path: undo.path });
  } catch (error) {
    emit({ type: PathEventType.UndoFailed, path: undo.path, message: errorText(error).message });
  }
}
