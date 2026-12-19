import { useEffect, useReducer, useRef } from "react";
import type { ReactNode } from "react";
import { CopyIcon, CheckIcon, MinusIcon, PlusIcon, RotateCcwIcon } from "lucide-react";
import { Dialog, DialogContent, DialogTitle, DialogDescription } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Tip, TooltipGroup } from "../sidebar/Tip";
import { useCopied } from "../../lib/UseCopied";
import { INITIAL_VISUAL_VIEW, ViewEvent, visualView } from "./VisualView";
import { visualPng } from "./VisualExport";

function Canvas({ children, type }: { children: ReactNode; type: string }) {
  const [view, dispatch] = useReducer(visualView, INITIAL_VISUAL_VIEW);
  const viewport = useRef<HTMLDivElement>(null);
  const content = useRef<HTMLDivElement>(null);
  const { copied, copyImage } = useCopied();
  useEffect(() => {
    const node = viewport.current;
    if (node === null) return;
    const wheel = (event: WheelEvent) => {
      event.preventDefault();
      const bounds = node.getBoundingClientRect();
      dispatch({ kind: ViewEvent.Zoom, factor: Math.exp(-event.deltaY * 0.002), x: event.clientX - bounds.left - bounds.width / 2, y: event.clientY - bounds.top - bounds.height / 2 });
    };
    node.addEventListener("wheel", wheel, { passive: false });
    return () => node.removeEventListener("wheel", wheel);
  }, []);
  return <>
    <TooltipGroup><div className="flex shrink-0 items-center gap-1 border-b p-2 pr-12">
      <DialogTitle className="mr-auto truncate text-sm">{type} viewer</DialogTitle>
      <Tip label="Zoom out"><Button variant="ghost" size="icon-sm" aria-label="Zoom out" onClick={() => dispatch({ kind: ViewEvent.Zoom, factor: 0.8, x: 0, y: 0 })}><MinusIcon /></Button></Tip>
      <span className="w-12 text-center text-xs tabular-nums">{Math.round(view.zoom * 100)}%</span>
      <Tip label="Zoom in"><Button variant="ghost" size="icon-sm" aria-label="Zoom in" onClick={() => dispatch({ kind: ViewEvent.Zoom, factor: 1.25, x: 0, y: 0 })}><PlusIcon /></Button></Tip>
      <Tip label="Reset view"><Button variant="ghost" size="icon-sm" aria-label="Reset view" onClick={() => dispatch({ kind: ViewEvent.Reset })}><RotateCcwIcon /></Button></Tip>
      <Tip label={copied ? "Copied image" : "Copy as image"}><Button variant="ghost" size="icon-sm" aria-label={copied ? "Copied image" : "Copy as image"} onClick={() => { if (content.current !== null) void copyImage(() => visualPng(content.current!)); }}>{copied ? <CheckIcon /> : <CopyIcon />}</Button></Tip>
    </div></TooltipGroup>
    <DialogDescription className="sr-only">Drag to pan. Scroll to zoom. Reset view returns to the original size.</DialogDescription>
    <div ref={viewport} data-slot="visual-viewport" tabIndex={0} className="flex min-h-0 flex-1 touch-none items-center justify-center overflow-hidden bg-background outline-none cursor-grab active:cursor-grabbing"
      onPointerDown={event => { if (event.button !== 0) return; event.currentTarget.setPointerCapture(event.pointerId); dispatch({ kind: ViewEvent.Start, id: event.pointerId, x: event.clientX, y: event.clientY }); }}
      onPointerMove={event => dispatch({ kind: ViewEvent.Move, id: event.pointerId, x: event.clientX, y: event.clientY })}
      onPointerUp={event => dispatch({ kind: ViewEvent.End, id: event.pointerId })}
      onPointerCancel={event => dispatch({ kind: ViewEvent.End, id: event.pointerId })}
      onLostPointerCapture={event => dispatch({ kind: ViewEvent.End, id: event.pointerId })}
      onKeyDown={event => { if (event.key === "0") dispatch({ kind: ViewEvent.Reset }); }}>
      <div ref={content} data-slot="visual-content" data-type={type} data-zoom={view.zoom} className="pointer-events-none w-full max-w-[1100px] shrink-0 select-none [&_img]:mx-auto [&_img]:max-w-full [&_svg]:max-w-full" style={{ transform: `translate(${view.x}px, ${view.y}px) scale(${view.zoom})`, transformOrigin: "center" }}>{children}</div>
    </div>
  </>;
}

export function VisualModal({ open, onOpenChange, children, type }: { open: boolean; onOpenChange: (open: boolean) => void; children: ReactNode; type: string }) {
  return <Dialog open={open} onOpenChange={onOpenChange}><DialogContent className="flex h-[90vh] w-[95vw] max-w-none flex-col gap-0 overflow-hidden p-0 sm:max-w-none">{open ? <Canvas type={type}>{children}</Canvas> : null}</DialogContent></Dialog>;
}
