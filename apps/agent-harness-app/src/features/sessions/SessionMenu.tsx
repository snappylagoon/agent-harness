import { ArchiveIcon, CodeIcon, MoreHorizontalIcon, PencilIcon, SettingsIcon, Trash2Icon, Undo2Icon } from "lucide-react";
import { Suspense, lazy, useReducer } from "react";
import type { ReactNode } from "react";

import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { cn } from "cn";
import { Tip } from "../sidebar/Tip";
import { useSessionActions } from "./Actions";
import { isArchived, sessionName } from "./Edit";
import { CLOSED_SESSION_DIALOG, SessionDialogEventType, SessionDialogKind, reduceSessionDialog, sessionOfDialog, settingsIdOfDialog, automationIdOfDialog } from "./SessionDialog";
import type { SessionDialogKind as Kind } from "./SessionDialog";
import { ArchiveSessionDialog, DeleteSessionDialog, RenameSessionDialog } from "./SessionDialogs";
import type { SessionRef } from "./SessionDialogs";
import { SessionSettingsDialog } from "./SessionSettingsDialog";
const AutomationDialog = lazy(() => import("../automation/AutomationDialog").then((module) => ({ default: module.AutomationDialog })));

// The "More options" menu of a session and the dialogs it opens. `useSessionMenu` gives the menu of a row (`menu(row)`) and the dialogs to
// render once (`dialogs`): the sidebar and "All sessions" use the same. A live session offers Rename, Settings and Archive; an archived one
// Restore and Delete (Delete asks first). Restore acts at once.

export type SessionMenuRow = SessionRef & { readonly state: string };

export function useSessionMenu({ onDeleted }: { onDeleted?: (sessionId: string) => void } = {}): { menu: (row: SessionMenuRow, className?: string) => ReactNode; dialogs: ReactNode } {
  const actions = useSessionActions();
  const [dialog, send] = useReducer(reduceSessionDialog, CLOSED_SESSION_DIALOG);
  const close = (kind: Kind) => (): void => send({ type: SessionDialogEventType.Close, kind });
  const open = (kind: typeof SessionDialogKind.Rename | typeof SessionDialogKind.Archive | typeof SessionDialogKind.Delete, session: SessionRef): void => send({ type: SessionDialogEventType.Open, dialog: { kind, session } });
  return {
    menu: (row, className) => (
      <SessionMenu
        row={row}
        {...(className === undefined ? {} : { className })}
        onRename={() => open(SessionDialogKind.Rename, row)}
        onSettings={() => send({ type: SessionDialogEventType.Open, dialog: { kind: SessionDialogKind.Settings, sessionId: row.id } })}
        onAutomation={() => send({ type: SessionDialogEventType.Open, dialog: { kind: SessionDialogKind.Automation, sessionId: row.id } })}
        onArchive={() => open(SessionDialogKind.Archive, row)}
        onRestore={() => actions.restore.mutate(row.id)}
        onDelete={() => open(SessionDialogKind.Delete, row)}
      />
    ),
    dialogs: (
      <>
        <RenameSessionDialog session={sessionOfDialog(dialog, SessionDialogKind.Rename)} onClose={close(SessionDialogKind.Rename)} />
        <SessionSettingsDialog sessionId={settingsIdOfDialog(dialog)} onClose={close(SessionDialogKind.Settings)} />
        {automationIdOfDialog(dialog) !== null ? <Suspense fallback={<p role="status">Loading automation editor…</p>}><AutomationDialog key={automationIdOfDialog(dialog)!} sessionId={automationIdOfDialog(dialog)!} onClose={close(SessionDialogKind.Automation)} /></Suspense> : null}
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

type Handlers = { onRename: () => void; onSettings: () => void; onAutomation: () => void; onArchive: () => void; onRestore: () => void; onDelete: () => void };

/**
 * The ellipsis button. It sits over the right end of a row (`group/row` on the row): shown while the pointer is on the row, while focus is in
 * it, while its menu is open, and always where there is no hover (touch). A sibling of the row's link, so opening it never navigates.
 */
function SessionMenu({ row, className, onRename, onSettings, onAutomation, onArchive, onRestore, onDelete }: { row: SessionMenuRow; className?: string } & Handlers) {
  const archived = isArchived(row);
  const name = sessionName(row.title);
  return (
    <DropdownMenu>
      <Tip label="More options" side="top">
        <DropdownMenuTrigger
          aria-label={`More options for ${name}`}
          className={cn(
            "absolute top-1/2 right-1.5 inline-flex size-7 -translate-y-1/2 items-center justify-center rounded-md text-muted-foreground outline-none hover:bg-background hover:text-foreground focus-visible:opacity-100 focus-visible:ring-3 focus-visible:ring-sidebar-ring/50 aria-expanded:bg-background aria-expanded:text-foreground aria-expanded:opacity-100 [@media(hover:hover)]:opacity-0 [@media(hover:hover)]:group-focus-within/row:opacity-100 [@media(hover:hover)]:group-hover/row:opacity-100",
            className,
          )}
        >
          <MoreHorizontalIcon className="size-4" aria-hidden="true" />
        </DropdownMenuTrigger>
      </Tip>
      <DropdownMenuContent side="right" align="start" className="w-44">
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
