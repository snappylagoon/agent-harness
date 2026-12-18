import type { DockviewApi } from "dockview-react";

import { ProbeCounter, probeCount } from "../../lib/ResizeProbe";

// The library follows the size of its element through a ResizeObserver whose callback it defers by one animation frame, and places the panels it draws over the groups (the chat panes
// are drawn that way, to keep their state) in a second frame. While the element changes size every frame (a sidebar being dragged) the groups and the panes were
// therefore always one or two frames behind their frame: a strip of background beside them, or a pane cut off. With `disableAutoResizing` the dock is told its size here,
// in the observer's own callback (it runs after layout and before paint, in the same frame, and at most once per frame: at most one api.layout() per animation frame), and the panels are placed at once.
// The dock is laid out live during a panel drag: it does not wait for the resize hold (lib/ResizeHold.ts). Only the native browser panes and the terminal PTY wait for it.

type Placement = { readonly overlayRenderContainer?: { readonly updateAllPositions?: () => void } };

type Size = { readonly width: number; readonly height: number };

/** Lay the dock out to the element's size on every change of it: at most one `api.layout()` per animation frame, with no frame of lag. Returns the disposer.
 *  The first change of a frame is laid out at once (before paint). A later change in the same frame is kept as pending (the latest wins) and laid out by the next frame callback. */
export function followSize(element: HTMLElement, api: DockviewApi): () => void {
  let last: Size | undefined;
  let laidThisFrame = false;
  let pending: Size | undefined;
  let frame: number | undefined;
  const lay = (width: number, height: number): void => {
    if (width <= 0 || height <= 0) return;
    if (last !== undefined && last.width === width && last.height === height) return;
    last = { width, height };
    probeCount(ProbeCounter.DockLayout);
    api.layout(width, height);
    // The library places the panels it draws over the groups (the chat panes) in its own later frame. With disableAutoResizing we place them at once: without this call the panes are one frame behind the groups.
    (api as unknown as { readonly component?: Placement }).component?.overlayRenderContainer?.updateAllPositions?.();
  };
  const onFrame = (): void => {
    frame = undefined;
    const next = pending;
    pending = undefined;
    if (next === undefined) {
      laidThisFrame = false;
      return;
    }
    lay(next.width, next.height);
    frame = requestAnimationFrame(onFrame);
  };
  const observer = new ResizeObserver((entries) => {
    const box = entries.at(-1)?.contentRect;
    if (box === undefined) return;
    const size = { width: box.width, height: box.height };
    if (laidThisFrame) {
      pending = size;
      return;
    }
    laidThisFrame = true;
    lay(size.width, size.height);
    frame = requestAnimationFrame(onFrame);
  });
  observer.observe(element);
  lay(element.clientWidth, element.clientHeight);
  return () => {
    observer.disconnect();
    if (frame !== undefined) cancelAnimationFrame(frame);
    frame = undefined;
    pending = undefined;
  };
}
