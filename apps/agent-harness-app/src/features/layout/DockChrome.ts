import { dragRegionProps } from "../shell/WindowFrame";
import type { WindowFrame } from "../shell/WindowFrame";
import { STRIP } from "./TabStripFit";

/** Dockview owns these elements. Mark only header containers: Tauri's deep
 * regions exclude tabs, buttons, inputs and other interactive descendants. */
export function applyDockDragRegions(group: HTMLElement, frame: WindowFrame): void {
  const props = dragRegionProps(frame, "deep");
  const strip = group.querySelector<HTMLElement>(STRIP.strip);
  if (strip === null) return;
  for (const element of [strip, ...strip.querySelectorAll<HTMLElement>(`${STRIP.tabs}, ${STRIP.void}`)]) {
    if (props["data-tauri-drag-region"] === undefined) element.removeAttribute("data-tauri-drag-region");
    else element.setAttribute("data-tauri-drag-region", props["data-tauri-drag-region"]);
  }
}

/** A live ghost is a visual copy, never another focusable/accessibility tab. */
export function prepareTabGhost(ghost: HTMLElement): void {
  ghost.inert = true;
  ghost.setAttribute("aria-hidden", "true");
  ghost.removeAttribute("id");
  for (const element of ghost.querySelectorAll("[id]")) element.removeAttribute("id");
}
