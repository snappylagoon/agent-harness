import { TaskFolderPhase } from "@agent-harness/protocol/TaskFolderPhase";

import { LabelTier } from "./ComposerCompact";
import type { WorkspaceListItem } from "../workspaces/WorkspaceRows";

// The task folder chip of the composer footer. Pure state and view model, no React.
//
// States (one per view):
//   session not started : Draft (no pick = project root) <-Pick(name)-> DraftPicked; Pick(null) / stale pick / project change -> Draft
//   session started     : ProjectRoot (no folder), Folder (bound, ready), ReadOnly (bound, another session writes), Missing (bound folder gone)
// The host has no method to rebind a started session, so Pick is only offered before the first turn; a started session can only Unbind (or Recreate a missing folder).

/** The label tier of the chip text: it goes first when the chat column narrows (with the sub-agents word, before the folders chip). */
export const TASK_FOLDER_LABEL_TIER = LabelTier.Tertiary;

/**
 * The size classes of the chip (written out in full so Tailwind finds them). The footer is one row at every width (`FOOTER_ROW`), so a long folder name is cut at a cap
 * that grows with the chat column, and under the label threshold the chip is an icon-only 24px button. It is never hidden, at any width: it carries the read-only and
 * missing warnings (its `data-state`, aria-label and tooltip). Proven in a real browser at the column widths 280 to 1000 by `scripts/TaskFolderGeometry.ts`.
 */
export const TASK_FOLDER_CHIP_SIZE = "max-w-32 @min-[56rem]/chat:max-w-56 @max-[52rem]/chat:w-6 @max-[52rem]/chat:px-0";
export const TASK_FOLDER_LABEL_CLASS = "min-w-0 truncate";

export const PROJECT_ROOT_LABEL = "Project root";
export const MISSING_LABEL = "Missing";
export const READ_ONLY_LABEL = "Read-only";

export const TaskFolderChipKind = {
  ProjectRoot: "project_root",
  Folder: "folder",
  Missing: "missing",
  ReadOnly: "read_only",
  Draft: "draft",
  DraftPicked: "draft_picked",
} as const;
export type TaskFolderChipKind = (typeof TaskFolderChipKind)[keyof typeof TaskFolderChipKind];

/** The tone of the chip's icon, which is all of the chip when it is icon-only: a missing folder is destructive and a read-only one amber (written out in full so Tailwind finds them); the other kinds keep the button's own colour. */
export function taskFolderIconTone(kind: TaskFolderChipKind): string {
  if (kind === TaskFolderChipKind.Missing) return "text-destructive";
  if (kind === TaskFolderChipKind.ReadOnly) return "text-amber-600 dark:text-amber-400";
  return "";
}
export const TaskFolderChipAction = {
  Pick: "pick",
  Recreate: "recreate",
  Unbind: "unbind",
} as const;
export type TaskFolderChipAction = (typeof TaskFolderChipAction)[keyof typeof TaskFolderChipAction];

/** The actions of each kind. */
const ACTIONS: Readonly<Record<TaskFolderChipKind, readonly TaskFolderChipAction[]>> = {
  [TaskFolderChipKind.ProjectRoot]: [],
  [TaskFolderChipKind.Folder]: [TaskFolderChipAction.Unbind],
  [TaskFolderChipKind.Missing]: [TaskFolderChipAction.Recreate, TaskFolderChipAction.Unbind],
  [TaskFolderChipKind.ReadOnly]: [TaskFolderChipAction.Unbind],
  [TaskFolderChipKind.Draft]: [TaskFolderChipAction.Pick],
  [TaskFolderChipKind.DraftPicked]: [TaskFolderChipAction.Pick],
};

export function taskFolderChipActions(kind: TaskFolderChipKind): readonly TaskFolderChipAction[] {
  return ACTIONS[kind];
}

interface ChipViewBase {
  readonly label: string;
  readonly tip: string;
  readonly ariaLabel: string;
  readonly actions: readonly TaskFolderChipAction[];
}

export type TaskFolderChipView =
  | (ChipViewBase & { readonly kind: typeof TaskFolderChipKind.ProjectRoot })
  | (ChipViewBase & { readonly kind: typeof TaskFolderChipKind.Folder; readonly folder: string })
  | (ChipViewBase & { readonly kind: typeof TaskFolderChipKind.Missing; readonly folder: string })
  | (ChipViewBase & { readonly kind: typeof TaskFolderChipKind.ReadOnly; readonly folder: string; readonly writer: string })
  | (ChipViewBase & { readonly kind: typeof TaskFolderChipKind.Draft })
  | (ChipViewBase & { readonly kind: typeof TaskFolderChipKind.DraftPicked; readonly folder: string });

export interface TaskFolderChipInput {
  /** Null on the new-session landing: the session has not started. */
  readonly sessionId: string | null;
  readonly project: { readonly id: string; readonly name: string } | null;
  /** Started session: the bound folder name. New session: the pick. */
  readonly workspace: string | null;
  /** The session that writes in the bound folder; null when none is known. */
  readonly writer: string | null;
  readonly folders: readonly Pick<WorkspaceListItem, "name" | "phase">[];
}

/** The view of the chip, or null when there is no project (nothing to pick from). */
export function taskFolderChipView(input: TaskFolderChipInput): TaskFolderChipView | null {
  const { sessionId, project, workspace, writer, folders } = input;
  if (project === null) return null;
  const found = workspace === null ? undefined : folders.find((folder) => folder.name === workspace);
  const view = (kind: TaskFolderChipKind, label: string, tip: string) => ({ kind, label, tip, ariaLabel: `Workspace: ${tip}`, actions: ACTIONS[kind] });

  if (sessionId === null) {
    if (workspace === null || found === undefined || found.phase === TaskFolderPhase.Missing) {
      return {
        ...view(TaskFolderChipKind.Draft, PROJECT_ROOT_LABEL, `${project.name} project root. Pick a workspace for this session.`),
        kind: TaskFolderChipKind.Draft,
      };
    }
    return {
      ...view(TaskFolderChipKind.DraftPicked, workspace, `Workspace ${workspace} in ${project.name}. Pick another.`),
      kind: TaskFolderChipKind.DraftPicked,
      folder: workspace,
    };
  }

  if (workspace === null) {
    return { ...view(TaskFolderChipKind.ProjectRoot, PROJECT_ROOT_LABEL, `This session works in the ${project.name} project root.`), kind: TaskFolderChipKind.ProjectRoot };
  }
  if (found === undefined || found.phase === TaskFolderPhase.Missing) {
    return {
      ...view(TaskFolderChipKind.Missing, MISSING_LABEL, `Workspace ${workspace} is missing on disk. Recreate it or unbind this session.`),
      kind: TaskFolderChipKind.Missing,
      folder: workspace,
    };
  }
  if (writer !== null && writer !== sessionId) {
    return {
      ...view(TaskFolderChipKind.ReadOnly, READ_ONLY_LABEL, `Workspace ${workspace} is written by another session. This session reads only.`),
      kind: TaskFolderChipKind.ReadOnly,
      folder: workspace,
      writer,
    };
  }
  return { ...view(TaskFolderChipKind.Folder, workspace, `This session works in workspace ${workspace}.`), kind: TaskFolderChipKind.Folder, folder: workspace };
}

// The pick of a new session.
//   Pick(name|null)       -> { pick: name }
//   ProjectChanged        -> { pick: null }  (the folders belong to the old project)
//   FoldersChanged(names) -> { pick: null } when the pick is no longer in the list, else unchanged (a stale pick falls back to the project root)
//   Started               -> { pick: null }  (the host now holds the binding)

export const TaskFolderPickEventKind = {
  Pick: "pick",
  ProjectChanged: "project_changed",
  FoldersChanged: "folders_changed",
  Started: "started",
} as const;
export type TaskFolderPickEventKind = (typeof TaskFolderPickEventKind)[keyof typeof TaskFolderPickEventKind];

export interface TaskFolderPickState {
  readonly pick: string | null;
}

export type TaskFolderPickEvent =
  | { readonly kind: typeof TaskFolderPickEventKind.Pick; readonly name: string | null }
  | { readonly kind: typeof TaskFolderPickEventKind.ProjectChanged }
  | { readonly kind: typeof TaskFolderPickEventKind.FoldersChanged; readonly names: readonly string[] }
  | { readonly kind: typeof TaskFolderPickEventKind.Started };

export const INITIAL_TASK_FOLDER_PICK: TaskFolderPickState = { pick: null };

export function reduceTaskFolderPick(state: TaskFolderPickState, event: TaskFolderPickEvent): TaskFolderPickState {
  switch (event.kind) {
    case TaskFolderPickEventKind.Pick:
      return state.pick === event.name ? state : { pick: event.name };
    case TaskFolderPickEventKind.ProjectChanged:
    case TaskFolderPickEventKind.Started:
      return state.pick === null ? state : INITIAL_TASK_FOLDER_PICK;
    case TaskFolderPickEventKind.FoldersChanged:
      return state.pick === null || event.names.includes(state.pick) ? state : INITIAL_TASK_FOLDER_PICK;
    default: {
      const unreachable: never = event;
      return unreachable;
    }
  }
}
