import type { DockviewApi } from "dockview-react";

import { ProbeCounter, probeCount } from "../../lib/ResizeProbe";


type Placement = { readonly overlayRenderContainer?: { readonly updateAllPositions?: () => void } };

type Size = { readonly width: number; readonly height: number };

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
