import { assertNever } from "@agent-harness/client-sdk";

// The right-click (context) menu of a sidebar row, as plain data: which kind of row it is and which actions that kind offers, in order. The
// component (`RowContextMenu.tsx`) only draws and runs them. Every action is one the app already has (the session menu's dialogs, navigation,
// `turns.cancel`, `sessions.mark_seen`); nothing here needs a new host method.
//
//   kind          the row                                          actions, in order
//   chat          a top-level chat of the Chats segment            open, open_split, rename, settings, automation, copy_id, archive
//   orchestrator  a top-level session of the Projects segment      open, open_split, open_tasks, rename, settings, automation, copy_id, archive
//   sub_agent     a nested delegate under its orchestrator         open, open_split, open_parent, mark_seen (done, unseen), stop (working or blocked), copy_id
//   archived      any row of the Archived view                     restore, copy_id, delete
//
// A project's top-level session is the one `sessions.create` binds to the orchestrator by default (docs/PROJECTS.md), so the Projects segment's
// rows are the orchestrator kind; a row carries no agent binding that would tell them apart.

export const RowKind = { Chat: "chat", Orchestrator: "orchestrator", SubAgent: "sub_agent", Archived: "archived" } as const;
export type RowKind = (typeof RowKind)[keyof typeof RowKind];

export const RowAction = {
  Open: "open",
  OpenSplit: "open_split",
  OpenParent: "open_parent",
  OpenTasks: "open_tasks",
  Rename: "rename",
  Settings: "settings",
  Automation: "automation",
  CopyId: "copy_id",
  Archive: "archive",
  Restore: "restore",
  Delete: "delete",
  MarkSeen: "mark_seen",
  Stop: "stop",
} as const;
export type RowAction = (typeof RowAction)[keyof typeof RowAction];

/** What decides which of a kind's actions are offered right now. */
export type RowFacts = {
  /** The dock is on: a row can open beside the current chat. */
  readonly dock: boolean;
  /** A sub-agent that is working or blocked (a turn can be stopped). */
  readonly running: boolean;
  /** A sub-agent that finished and the person has not opened yet. */
  readonly unseen: boolean;
};

export const NO_FACTS: RowFacts = { dock: false, running: false, unseen: false };

/** The kind of a row: the archived view first, then a nested delegate, then the segment it is listed in. */
export function rowKind(row: { readonly archived: boolean; readonly subAgent: boolean; readonly inProject: boolean }): RowKind {
  if (row.archived) return RowKind.Archived;
  if (row.subAgent) return RowKind.SubAgent;
  return row.inProject ? RowKind.Orchestrator : RowKind.Chat;
}

const OWN: readonly RowAction[] = [RowAction.Rename, RowAction.Settings, RowAction.Automation, RowAction.CopyId, RowAction.Archive];

function offered(kind: RowKind): readonly RowAction[] {
  switch (kind) {
    case RowKind.Chat:
      return [RowAction.Open, RowAction.OpenSplit, ...OWN];
    case RowKind.Orchestrator:
      return [RowAction.Open, RowAction.OpenSplit, RowAction.OpenTasks, ...OWN];
    case RowKind.SubAgent:
      return [RowAction.Open, RowAction.OpenSplit, RowAction.OpenParent, RowAction.MarkSeen, RowAction.Stop, RowAction.CopyId];
    case RowKind.Archived:
      return [RowAction.Restore, RowAction.CopyId, RowAction.Delete];
    default:
      return assertNever(kind, "row kind");
  }
}

/** The actions of a kind that apply now. */
export function rowActions(kind: RowKind, facts: RowFacts = NO_FACTS): RowAction[] {
  return offered(kind).filter((action) => {
    switch (action) {
      case RowAction.OpenSplit:
        return facts.dock;
      case RowAction.MarkSeen:
        return facts.unseen;
      case RowAction.Stop:
        return facts.running;
      default:
        return true;
    }
  });
}
