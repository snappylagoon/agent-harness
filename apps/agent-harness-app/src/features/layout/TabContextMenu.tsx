import { ChevronRightIcon, CopyIcon, ExternalLinkIcon, PencilIcon, PinIcon, PinOffIcon, SquareSplitHorizontalIcon, SquareTerminalIcon, XIcon, ListXIcon } from "lucide-react";
import { useState } from "react";

import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuShortcut, DropdownMenuSub, DropdownMenuSubContent, DropdownMenuSubTrigger } from "@/components/ui/dropdown-menu";
import { Input } from "@/components/ui/input";
import { useCopied } from "../../lib/UseCopied";
import { virtualAnchor } from "../sidebar/RowContextMenu";
import type { LayoutDoc, PaneId } from "./Layout";
import { closeOthers, moveToSplit, renameTab, setTabColor, SPLIT_DIRECTIONS, TAB_COLORS, TAB_COLOR_PAINT, tabMenuModel, togglePinned } from "./TabMenu";
import { closePane } from "./Layout";

// The popup of the right mouse button over a tab. It draws `tabMenuModel` and applies the pure changes of `TabMenu.ts` through `update`.

export type TabMenuPoint = { readonly x: number; readonly y: number };
type Update = (change: (doc: LayoutDoc) => LayoutDoc) => void;

export function TabContextMenu({ doc, paneId, point, update, onRename, onClose }: { doc: LayoutDoc; paneId: PaneId; point: TabMenuPoint | null; update: Update; onRename: () => void; onClose: () => void }) {
  const model = tabMenuModel(doc, paneId);
  const { copy } = useCopied();
  const reason = (why: string | null) => (why === null ? {} : { disabled: true, title: why });
  return (
    <DropdownMenu open={point !== null} onOpenChange={(open) => (open ? undefined : onClose())}>
      {point === null ? null : (
        <DropdownMenuContent aria-label="Tab" anchor={virtualAnchor(point)} side="bottom" align="start" sideOffset={0} className="w-56">
          <DropdownMenuSub>
            <DropdownMenuSubTrigger {...reason(model.split)}>
              <SquareSplitHorizontalIcon aria-hidden="true" />
              Move Tab to Split
              <ChevronRightIcon className="ml-auto" aria-hidden="true" />
            </DropdownMenuSubTrigger>
            <DropdownMenuSubContent>
              {SPLIT_DIRECTIONS.map(([direction, label]) => (
                <DropdownMenuItem key={direction} onClick={() => update((current) => moveToSplit(current, paneId, direction))}>{label}</DropdownMenuItem>
              ))}
            </DropdownMenuSubContent>
          </DropdownMenuSub>
          <DropdownMenuItem {...reason(model.newWindow)}><ExternalLinkIcon aria-hidden="true" />Move to New Window</DropdownMenuItem>
          <DropdownMenuSeparator />
          <DropdownMenuItem {...reason(model.terminal)}><SquareTerminalIcon aria-hidden="true" />Continue in terminal</DropdownMenuItem>
          <DropdownMenuSeparator />
          <DropdownMenuItem onClick={() => update((current) => togglePinned(current, paneId))}>
            {model.pinned ? <PinOffIcon aria-hidden="true" /> : <PinIcon aria-hidden="true" />}
            {model.pinned ? "Unpin Tab" : "Pin Tab"}
          </DropdownMenuItem>
          <DropdownMenuItem onClick={() => void copy(paneId)}><CopyIcon aria-hidden="true" />Copy Tab ID</DropdownMenuItem>
          <DropdownMenuSeparator />
          <DropdownMenuItem {...reason(model.close)} onClick={() => update((current) => closePane(current, paneId))}>
            <XIcon aria-hidden="true" />Close<DropdownMenuShortcut>Ctrl+W</DropdownMenuShortcut>
          </DropdownMenuItem>
          <DropdownMenuItem {...reason(model.closeOthers)} onClick={() => update((current) => closeOthers(current, paneId))}><ListXIcon aria-hidden="true" />Close Others</DropdownMenuItem>
          <DropdownMenuSeparator />
          <DropdownMenuItem onClick={onRename}><PencilIcon aria-hidden="true" />Change Title</DropdownMenuItem>
          <DropdownMenuSeparator />
          <div role="group" aria-label="Tab Color" className="px-2 py-1.5">
            <p className="mb-1.5 text-xs font-medium text-muted-foreground">Tab Color</p>
            <div className="flex flex-wrap gap-1.5">
              <button type="button" role="menuitemradio" aria-checked={model.color === null} aria-label="No color" onClick={() => { update((current) => setTabColor(current, paneId, null)); onClose(); }} className="relative size-5 rounded-full border-2 border-border outline-none after:absolute after:inset-x-0 after:top-1/2 after:h-px after:-rotate-45 after:bg-muted-foreground focus-visible:ring-3 focus-visible:ring-ring/50 aria-checked:ring-2 aria-checked:ring-foreground/60" />
              {TAB_COLORS.map((color) => (
                <button key={color} type="button" role="menuitemradio" aria-checked={model.color === color} aria-label={color} onClick={() => { update((current) => setTabColor(current, paneId, color)); onClose(); }} style={{ backgroundColor: TAB_COLOR_PAINT[color] }} className="size-5 rounded-full outline-none focus-visible:ring-3 focus-visible:ring-ring/50 aria-checked:ring-2 aria-checked:ring-foreground/60 aria-checked:ring-offset-1 aria-checked:ring-offset-popover" />
              ))}
            </div>
          </div>
        </DropdownMenuContent>
      )}
    </DropdownMenu>
  );
}

/** The Change Title dialog of a tab (null while closed). */
export function RenameTabDialog({ open, title, onSave, onClose }: { open: boolean; title: string; onSave: (title: string) => void; onClose: () => void }) {
  const [text, setText] = useState(title);
  return (
    <Dialog open={open} onOpenChange={(next) => (next ? undefined : onClose())}>
      <DialogContent>
        <form className="grid gap-4" onSubmit={(event) => { event.preventDefault(); onSave(text); onClose(); }}>
          <DialogHeader><DialogTitle>Change title</DialogTitle></DialogHeader>
          <Input aria-label="Tab title" autoFocus autoComplete="off" value={text} onChange={(event) => setText(event.target.value)} onFocus={(event) => event.currentTarget.select()} />
          <DialogFooter>
            <Button type="button" variant="outline" onClick={onClose}>Cancel</Button>
            <Button type="submit" disabled={text.trim() === ""}>Save</Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
