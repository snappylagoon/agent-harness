import { ArchiveIcon, CheckCheckIcon, CodeIcon, CopyIcon, ExternalLinkIcon, KanbanIcon, PencilIcon, SettingsIcon, SquareIcon, SquareSplitHorizontalIcon, Trash2Icon, RobotArmIcon, Undo2Icon } from "lucide-react";
import type { HTMLAttributes, MouseEvent, ReactNode } from "react";
import { Fragment, useState } from "react";

import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator } from "@/components/ui/dropdown-menu";
import { RowAction } from "./RowMenu";

// The popup of the right mouse button (and of the ContextMenu key and Shift+F10, which the browser sends as the same `contextmenu` event) over a
// sidebar row. It is the app's own dropdown menu, opened at the pointer: the same keyboard behaviour (arrows, Escape, focus back) and the same
// look as the "More options" menu. Which actions a row offers is `RowMenu.ts`; what each does is the caller's `run`.

type View = { readonly label: string; readonly Icon: typeof SquareIcon; readonly destructive?: true; readonly separated?: true };

/** What each action looks like. A separator sits before the actions that end a chat's life. */
export const ROW_ACTION_VIEW: Record<RowAction, View> = {
  [RowAction.Open]: { label: "Open", Icon: ExternalLinkIcon },
  [RowAction.OpenSplit]: { label: "Open in split", Icon: SquareSplitHorizontalIcon },
  [RowAction.OpenParent]: { label: "Open orchestrator", Icon: RobotArmIcon },
  [RowAction.OpenTasks]: { label: "Open tasks", Icon: KanbanIcon },
  [RowAction.Rename]: { label: "Rename", Icon: PencilIcon },
  [RowAction.Settings]: { label: "Settings", Icon: SettingsIcon },
  [RowAction.Automation]: { label: "Automation scripts", Icon: CodeIcon },
  [RowAction.CopyId]: { label: "Copy session id", Icon: CopyIcon },
  [RowAction.Archive]: { label: "Archive", Icon: ArchiveIcon, separated: true },
  [RowAction.Restore]: { label: "Restore", Icon: Undo2Icon },
  [RowAction.Delete]: { label: "Delete", Icon: Trash2Icon, destructive: true, separated: true },
  [RowAction.MarkSeen]: { label: "Mark as seen", Icon: CheckCheckIcon },
  [RowAction.Stop]: { label: "Stop", Icon: SquareIcon, destructive: true, separated: true },
};

type Point = { readonly x: number; readonly y: number };

/** Where the menu opens: at the pointer, or (a keyboard `contextmenu` carries 0,0) just under the start of the row. */
export function menuPoint(event: Pick<MouseEvent, "clientX" | "clientY">, row: Pick<DOMRect, "left" | "bottom">): Point {
  return event.clientX === 0 && event.clientY === 0 ? { x: row.left + 16, y: row.bottom } : { x: event.clientX, y: event.clientY };
}

export const virtualAnchor = ({ x, y }: Point) => ({ getBoundingClientRect: () => ({ x, y, left: x, top: y, right: x, bottom: y, width: 0, height: 0, toJSON: () => ({}) }) as DOMRect });

/** The row with its context menu; `rowProps` go on the row element (the hover reveal's handlers). `actions` empty: the browser's own menu is left alone. */
export function RowContextMenu({ actions, label, run, className, rowProps, children }: { actions: readonly RowAction[]; label: string; run: (action: RowAction) => void; className?: string; rowProps?: HTMLAttributes<HTMLDivElement> & { "data-reveal"?: boolean }; children: ReactNode }) {
  const [point, setPoint] = useState<Point | null>(null);
  return (
    <div
      {...rowProps}
      {...(className === undefined ? {} : { className })}
      onContextMenu={(event) => {
        if (actions.length === 0) return;
        event.preventDefault();
        setPoint(menuPoint(event, event.currentTarget.getBoundingClientRect()));
      }}
    >
      {children}
      <DropdownMenu open={point !== null} onOpenChange={(open) => (open ? undefined : setPoint(null))}>
        {point === null ? null : (
          <DropdownMenuContent aria-label={label} anchor={virtualAnchor(point)} side="bottom" align="start" sideOffset={0} className="w-48">
            {actions.map((action) => {
              const view = ROW_ACTION_VIEW[action];
              return (
                <Fragment key={action}>
                  {view.separated === true ? <DropdownMenuSeparator /> : null}
                  <DropdownMenuItem variant={view.destructive === true ? "destructive" : "default"} onClick={() => run(action)}>
                    <view.Icon aria-hidden="true" />
                    {view.label}
                  </DropdownMenuItem>
                </Fragment>
              );
            })}
          </DropdownMenuContent>
        )}
      </DropdownMenu>
    </div>
  );
}
