import { useRender } from "@base-ui/react/use-render";
import { ArchiveIcon, CheckCheckIcon, CodeIcon, CopyIcon, ExternalLinkIcon, KanbanIcon, PencilIcon, PinIcon, PinOffIcon, SettingsIcon, SquareIcon, SquareSplitHorizontalIcon, Trash2Icon, RobotArmIcon, Undo2Icon, FolderMinusIcon, FolderXIcon } from "lucide-react";
import type { HTMLAttributes, MouseEvent, ReactElement, ReactNode } from "react";
import { Fragment, useState } from "react";

import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator } from "@/components/ui/dropdown-menu";
import { RowAction } from "./RowMenu";


type View = { readonly label: string; readonly Icon: typeof SquareIcon; readonly destructive?: true; readonly separated?: true };

export const ROW_ACTION_VIEW: Record<RowAction, View> = {
  [RowAction.Open]: { label: "Open", Icon: ExternalLinkIcon },
  [RowAction.OpenSplit]: { label: "Open in split", Icon: SquareSplitHorizontalIcon },
  [RowAction.OpenParent]: { label: "Open orchestrator", Icon: RobotArmIcon },
  [RowAction.OpenTasks]: { label: "Open tasks", Icon: KanbanIcon },
  [RowAction.Pin]: { label: "Pin session", Icon: PinIcon },
  [RowAction.Unpin]: { label: "Unpin session", Icon: PinOffIcon },
  [RowAction.RemoveFromFolder]: { label: "Remove from folder", Icon: FolderMinusIcon },
  [RowAction.DeleteFolder]: { label: "Delete folder", Icon: FolderXIcon },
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

export function menuPoint(event: Pick<MouseEvent, "clientX" | "clientY">, row: Pick<DOMRect, "left" | "bottom">): Point {
  return event.clientX === 0 && event.clientY === 0 ? { x: row.left + 16, y: row.bottom } : { x: event.clientX, y: event.clientY };
}

export const virtualAnchor = ({ x, y }: Point) => ({ getBoundingClientRect: () => ({ x, y, left: x, top: y, right: x, bottom: y, width: 0, height: 0, toJSON: () => ({}) }) as DOMRect });

export function RowContextMenu({ actions, label, run, className, rowProps, render, children }: {
  actions: readonly RowAction[];
  label: string;
  run: (action: RowAction) => void;
  className?: string;
  rowProps?: HTMLAttributes<HTMLDivElement> & { "data-reveal"?: boolean };
  render?: ReactElement;
  children: ReactNode;
}) {
  const [point, setPoint] = useState<Point | null>(null);
  const row = useRender({
    defaultTagName: "div",
    render,
    props: {
      ...rowProps,
      className,
      children,
      onContextMenu: (event: MouseEvent<HTMLDivElement>) => {
        if (actions.length === 0) return;
        event.preventDefault();
        setPoint(menuPoint(event, event.currentTarget.getBoundingClientRect()));
      },
    },
  });
  return (
    <>
      {row}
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
    </>
  );
}
