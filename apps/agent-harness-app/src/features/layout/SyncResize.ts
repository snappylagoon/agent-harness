import type { DockviewApi } from "dockview-react";

import { ProbeCounter, probeCount } from "../../lib/ResizeProbe";

// The library follows the size of its element through a ResizeObserver whose callback it defers by one animation frame, and places the panels it draws over the groups (the chat panes
// are drawn that way, to keep their state) in a second frame. While the element changes size every frame (a sidebar being dragged) the groups and the panes were
// therefore always one or two frames behind their frame: a strip of background beside them, or a pane cut off. With `disableAutoResizing` the dock is told its size here,
// in the observer's own callback (it runs after layout and before paint, in the same frame, and at most once per frame), and the panels are placed at once.
// The dock is laid out live during a panel drag: it does not wait for the resize hold (lib/ResizeHold.ts). Only the native browser panes and the terminal PTY wait for it.

type Placement = { readonly overlayRenderContainer?: { readonly updateAllPositions?: () => void } };

/** Lay the dock out to the element's size on every change of it: one `api.layout()` per frame at most. Returns the disposer. */
export function followSize(element: HTMLElement, api: DockviewApi): () => void {
  const lay = (width: number, height: number): void => {
    if (width <= 0 || height <= 0) return;
    probeCount(ProbeCounter.DockLayout);
    api.layout(width, height);
    (api as unknown as { readonly component?: Placement }).component?.overlayRenderContainer?.updateAllPositions?.();
  };
  const observer = new ResizeObserver((entries) => {
    const box = entries[0]?.contentRect;
    if (box === undefined) return;
    lay(box.width, box.height);
  });
  observer.observe(element);
  lay(element.clientWidth, element.clientHeight);
  return () => observer.disconnect();
}
