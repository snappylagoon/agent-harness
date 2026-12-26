import { ArchiveIcon, CodeIcon, MoreHorizontalIcon, PencilIcon, SettingsIcon, Trash2Icon, Undo2Icon } from "lucide-react";
import { useReducer } from "react";
import type { ReactNode } from "react";

import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { cn } from "cn";
import { ROW_ACTION_VIEW } from "../sidebar/RowContextMenu";
import { RowAction } from "../sidebar/RowMenu";
import { Tip } from "../sidebar/Tip";
import { useSessionActions } from "./Actions";
import { isArchived, sessionName } from "./Edit";
import { CLOSED_SESSION_DIALOG, SessionDialogEventType, SessionDialogKind, reduceSessionDialog, sessionOfDialog, settingsIdOfDialog } from "./SessionDialog";
import type { SessionDialogKind as Kind } from "./SessionDialog";
import { ArchiveSessionDialog, DeleteSessionDialog, RenameSessionDialog } from "./SessionDialogs";
import type { SessionRef } from "./SessionDialogs";
import { SessionSettingsDialog } from "./SessionSettingsDialog";
import { useOpenAutomation } from "../automation/AutomationProvider";


export type SessionMenuRow = SessionRef & { readonly state: string };

type MenuOptions = { className?: string; onOpenChange?: (open: boolean) => void; pin?: { pinned: boolean; toggle: () => void } };

export function useSessionMenu({ onDeleted }: { onDeleted?: (sessionId: string) => void } = {}): { menu: (row: SessionMenuRow, options?: MenuOptions) => ReactNode;  handlers: (row: SessionMenuRow) => SessionMenuHandlers; dialogs: ReactNode } {
  const actions = useSessionActions();
  const openAutomation = useOpenAutomation();
  const [dialog, send] = useReducer(reduceSessionDialog, CLOSED_SESSION_DIALOG);
  const close = (kind: Kind) => (): void => send({ type: SessionDialogEventType.Close, kind });
  const open = (kind: typeof SessionDialogKind.Rename | typeof SessionDialogKind.Archive | typeof SessionDialogKind.Delete, session: SessionRef): void => send({ type: SessionDialogEventType.Open, dialog: { kind, session } });
  const handlers = (row: SessionMenuRow): SessionMenuHandlers => ({
    onRename: () => open(SessionDialogKind.Rename, row),
    onSettings: () => send({ type: SessionDialogEventType.Open, dialog: { kind: SessionDialogKind.Settings, sessionId: row.id } }),
    onAutomation: () => openAutomation(row.id),
    onArchive: () => open(SessionDialogKind.Archive, row),
    onRestore: () => actions.restore.mutate(row.id),
    onDelete: () => open(SessionDialogKind.Delete, row),
  });
  return {
    handlers,
    menu: (row, options = {}) => <SessionMenu row={row} {...options} {...handlers(row)} />,
    dialogs: (
      <>
        <RenameSessionDialog session={sessionOfDialog(dialog, SessionDialogKind.Rename)} onClose={close(SessionDialogKind.Rename)} />
        <SessionSettingsDialog sessionId={settingsIdOfDialog(dialog)} onClose={close(SessionDialogKind.Settings)} />
        <ArchiveSessionDialog session={sessionOfDialog(dialog, SessionDialogKind.Archive)} onClose={close(SessionDialogKind.Archive)} onConfirm={(session) => actions.archive.mutate(session.id)} />
        <DeleteSessionDialog
          session={sessionOfDialog(dialog, SessionDialogKind.Delete)}
          onClose={close(SessionDialogKind.Delete)}
          onConfirm={(session) => actions.remove.mutate(session.id, { onSuccess: () => onDeleted?.(session.id) })}
        />
      </>
    ),
  };
}

export type SessionMenuHandlers = { onRename: () => void; onSettings: () => void; onAutomation: () => void; onArchive: () => void; onRestore: () => void; onDelete: () => void };

function SessionMenu({ row, pin, className, onOpenChange, onRename, onSettings, onAutomation, onArchive, onRestore, onDelete }: { row: SessionMenuRow } & MenuOptions & SessionMenuHandlers) {
  const archived = isArchived(row);
  const pinAction = ROW_ACTION_VIEW[pin?.pinned ? RowAction.Unpin : RowAction.Pin];
  const name = sessionName(row.title);
  return (
    <DropdownMenu {...(onOpenChange === undefined ? {} : { onOpenChange })}>
      <Tip label="More options" side="top">
        <DropdownMenuTrigger
          aria-label={`More options for ${name}`}
          className={cn(
            "inline-flex size-(--chrome-control-height) shrink-0 items-center justify-center rounded-lg text-muted-foreground outline-none hover:bg-background hover:text-foreground focus-visible:ring-3 focus-visible:ring-sidebar-ring/50 aria-expanded:bg-background aria-expanded:text-foreground",
            className,
          )}
        >
          <MoreHorizontalIcon className="size-4" aria-hidden="true" />
        </DropdownMenuTrigger>
      </Tip>
      <DropdownMenuContent side="right" align="start" className="w-44">
        {pin && !archived && <DropdownMenuItem onClick={pin.toggle}><pinAction.Icon />{pinAction.label}</DropdownMenuItem>}
        <DropdownMenuItem onClick={onAutomation}><CodeIcon />Automation scripts</DropdownMenuItem>
        {archived ? (
          <>
            <DropdownMenuItem onClick={onRestore}>
              <Undo2Icon />
              Restore
            </DropdownMenuItem>
            <DropdownMenuSeparator />
            <DropdownMenuItem variant="destructive" onClick={onDelete}>
              <Trash2Icon />
              Delete
            </DropdownMenuItem>
          </>
        ) : (
          <>
            <DropdownMenuItem onClick={onRename}>
              <PencilIcon />
              Rename
            </DropdownMenuItem>
            <DropdownMenuItem onClick={onSettings}>
              <SettingsIcon />
              Settings
            </DropdownMenuItem>
            <DropdownMenuItem onClick={onArchive}>
              <ArchiveIcon />
              Archive
            </DropdownMenuItem>
          </>
        )}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
