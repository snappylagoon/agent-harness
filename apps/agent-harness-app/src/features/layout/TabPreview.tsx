import { createContext, useContext, useEffect, useRef, useState } from "react";
import type { ReactElement } from "react";
import { HoverCard, HoverCardContent, HoverCardTrigger } from "@/components/ui/hover-card";
import { PaneKind } from "./Constants";
import type { PaneRef } from "./Layout";
import { PANE_ICON } from "./TabIcons";

export const TabDragPhase = { Idle: "idle", Dragging: "dragging" } as const;
export const TabDragContext = createContext<(typeof TabDragPhase)[keyof typeof TabDragPhase]>(TabDragPhase.Idle);

/** Read only existing text; never activate a hidden pane, create a browser, or fetch its address. */
export function paneExcerpt(paneId: string): string {
  const pane = [...document.querySelectorAll<HTMLElement>("[data-pane-id]")].find(node => node.dataset.paneId === paneId);
  if (pane === undefined) return "";
  const walker = document.createTreeWalker(pane, NodeFilter.SHOW_TEXT);
  const text: string[] = [];
  let length = 0;
  for (let count = 0; count < 500 && length < 900; count++) {
    const node = walker.nextNode();
    if (node === null) break;
    if (node.parentElement?.closest('button,input,textarea,nav,header,footer,script,style,[aria-hidden=true],.sr-only,[contenteditable=true],[data-slot=input-group]')) continue;
    const value = node.textContent?.trim();
    if (value) { text.push(value); length += value.length; }
  }
  return text.join(" ").replace(/\s+/g, " ").slice(0, 900);
}

/** Base UI owns closed -> delayed hover -> open -> closed, including stale hover cancellation and unmount cleanup. */
export function TabPreview({ paneId, pane, title, children }: { paneId: string; pane: PaneRef | undefined; title: string; children: ReactElement }) {
  const [excerpt, setExcerpt] = useState("");
  const dragPhase = useContext(TabDragContext);
  const [open, setOpen] = useState(false);
  const hoverPhase = useRef(dragPhase);
  useEffect(() => { if (dragPhase === TabDragPhase.Dragging) { hoverPhase.current = dragPhase; setOpen(false); } }, [dragPhase]);
  const kind = pane?.kind ?? PaneKind.Chat;
  const Icon = PANE_ICON[kind];
  const source = pane?.url ?? pane?.path ?? pane?.cwd ?? pane?.pluginEntry ?? null;
  // Keep the native drag source mounted; reject delayed opens
  // during dragging. Drop/cancellation restores the normal long-hover preview.
  return <HoverCard open={dragPhase === TabDragPhase.Idle && open} onOpenChange={next => {
    const accepted = next && dragPhase === TabDragPhase.Idle && hoverPhase.current === TabDragPhase.Idle;
    setOpen(accepted);
    if (accepted) setExcerpt(kind === PaneKind.Browser ? "" : paneExcerpt(paneId));
  }}>
    <HoverCardTrigger render={children} onMouseEnter={() => { hoverPhase.current = dragPhase; }} onFocus={() => { hoverPhase.current = dragPhase; }} tabIndex={children.type === "button" ? 0 : -1} delay={900} closeDelay={100} />
    <HoverCardContent align="start" alignOffset={0} side="bottom" className="w-80 max-w-[calc(100vw-2rem)] space-y-2 p-3" data-slot="tab-preview" aria-label={`Preview: ${title}`}>
      <div className="flex items-start gap-2"><Icon aria-hidden className="mt-0.5 size-4 shrink-0" /><h3 className="min-w-0 break-words font-medium">{title}</h3></div>
      <p className="break-all text-xs text-muted-foreground">{source ?? kind.charAt(0).toUpperCase() + kind.slice(1)}</p>
      {excerpt === "" ? null : <p className="max-h-40 overflow-hidden whitespace-pre-wrap break-words text-xs text-muted-foreground mask-b-from-80%">{excerpt}</p>}
    </HoverCardContent>
  </HoverCard>;
}
