import { assertNever } from "@agent-harness/client-sdk";


export const RowKind = { Chat: "chat", Orchestrator: "orchestrator", SubAgent: "sub_agent" } as const;
export type RowKind = (typeof RowKind)[keyof typeof RowKind];

export const RowAction = {
  Open: "open",
  OpenSplit: "open_split",
  OpenParent: "open_parent",
  OpenTasks: "open_tasks",
  Pin: "pin",
  Unpin: "unpin",
  RemoveFromFolder: "remove_from_folder",
  DeleteFolder: "delete_folder",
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

export type RowFacts = {
  readonly dock: boolean;
  readonly running: boolean;
  readonly unseen: boolean;
  readonly tasks?: boolean;
  readonly pinned?: boolean;
  readonly inFolder?: boolean;
};

export const NO_FACTS: RowFacts = { dock: false, running: false, unseen: false };

export function rowKind(row: { readonly subAgent: boolean; readonly inProject: boolean }): RowKind {
  if (row.subAgent) return RowKind.SubAgent;
  return row.inProject ? RowKind.Orchestrator : RowKind.Chat;
}

const OWN: readonly RowAction[] = [RowAction.Rename, RowAction.Settings, RowAction.Automation, RowAction.CopyId, RowAction.Archive];

function offered(kind: RowKind): readonly RowAction[] {
  switch (kind) {
    case RowKind.Chat:
      return [RowAction.Open, RowAction.OpenSplit, RowAction.Pin, RowAction.Unpin, RowAction.RemoveFromFolder, ...OWN];
    case RowKind.Orchestrator:
      return [RowAction.Open, RowAction.OpenSplit, RowAction.OpenTasks, RowAction.Pin, RowAction.Unpin, RowAction.RemoveFromFolder, ...OWN];
    case RowKind.SubAgent:
      return [RowAction.Open, RowAction.OpenSplit, RowAction.OpenParent, RowAction.MarkSeen, RowAction.Stop, RowAction.CopyId];
    default:
      return assertNever(kind, "row kind");
  }
}

export function rowActions(kind: RowKind, facts: RowFacts = NO_FACTS): RowAction[] {
  return offered(kind).filter((action) => {
    switch (action) {
      case RowAction.OpenSplit:
        return facts.dock;
      case RowAction.MarkSeen:
        return facts.unseen;
      case RowAction.OpenTasks:
        return facts.tasks !== false;
      case RowAction.Pin:
        return facts.pinned === false;
      case RowAction.Unpin:
        return facts.pinned === true;
      case RowAction.Stop:
        return facts.running;
      case RowAction.RemoveFromFolder:
        return facts.inFolder === true;
      default:
        return true;
    }
  });
}
