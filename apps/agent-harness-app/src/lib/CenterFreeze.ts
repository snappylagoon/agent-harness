// The center area (`SidebarInset`: transcript, composer, dock) is frozen while the left sidebar or the shell rail is dragged. Those drags change
// the width of the center every frame, and a wrapped transcript, a container query or a toggle at its right edge would move with it. Instead, at
// the start of the drag the center's width is measured once and written as `--center-frozen-width`; `data-center-frozen` makes every child of the
// center that wide and anchors it to the right edge (`index.css`). The center itself clips, so only its left edge moves. At the end the attribute
// goes and the center reflows once, to its final width, in the same task as the commit. No React render is involved: it is a data attribute and
// a CSS variable on one node. The right sidebar drag and the dock sashes do not freeze (they get `data-center-resizing` only).
//
//   state    event         next     effect
//   Idle     HoldBegin     Resizing data-center-resizing on
//   Idle     CenterBegin   Frozen   measure, width variable, data-center-frozen on (center_freeze)
//   Resizing CenterBegin   Frozen   as above
//   Resizing HoldEnd       Idle     data-center-resizing off
//   Frozen   CenterEnd     Resizing data-center-frozen off (center_release)
//   Frozen   HoldEnd       Idle     both off (center_release)
//   Frozen   WindowResize  Resizing data-center-frozen off (center_release): the measured width is stale; the center follows live for the rest of the drag
//   any other pair is stale and changes nothing.
import { isCenterResizing, isResizeHolding, subscribeCenterResize, subscribeResizeHold, ResizeHoldState } from "./ResizeHold";
import { ProbeCounter, probeCount } from "./ResizeProbe";

export const CenterFreezePhase = { Idle: "idle", Resizing: "resizing", Frozen: "frozen" } as const;
export type CenterFreezePhase = (typeof CenterFreezePhase)[keyof typeof CenterFreezePhase];

export const CenterFreezeEvent = { HoldBegin: "hold_begin", HoldEnd: "hold_end", CenterBegin: "center_begin", CenterEnd: "center_end", WindowResize: "window_resize" } as const;
export type CenterFreezeEvent = (typeof CenterFreezeEvent)[keyof typeof CenterFreezeEvent];

export function reduceCenterFreeze(phase: CenterFreezePhase, event: CenterFreezeEvent): CenterFreezePhase {
  switch (phase) {
    case CenterFreezePhase.Idle:
      if (event === CenterFreezeEvent.HoldBegin) return CenterFreezePhase.Resizing;
      if (event === CenterFreezeEvent.CenterBegin) return CenterFreezePhase.Frozen;
      return phase;
    case CenterFreezePhase.Resizing:
      if (event === CenterFreezeEvent.HoldEnd) return CenterFreezePhase.Idle;
      if (event === CenterFreezeEvent.CenterBegin) return CenterFreezePhase.Frozen;
      return phase;
    case CenterFreezePhase.Frozen:
      if (event === CenterFreezeEvent.HoldEnd) return CenterFreezePhase.Idle;
      if (event === CenterFreezeEvent.CenterEnd || event === CenterFreezeEvent.WindowResize) return CenterFreezePhase.Resizing;
      return phase;
  }
}

export const CENTER_SELECTOR = "[data-slot=sidebar-inset]";
export const CENTER_FROZEN_ATTRIBUTE = "data-center-frozen";
export const CENTER_RESIZING_ATTRIBUTE = "data-center-resizing";
export const CENTER_FROZEN_WIDTH_VARIABLE = "--center-frozen-width";

export type CenterFreeze = { phase(): CenterFreezePhase; dispose(): void };

/** Follow the resize hold and freeze the center node found by `find` (default: the shell's `SidebarInset`). Reads the hold when made. */
export function createCenterFreeze(find: () => HTMLElement | null = () => document.querySelector<HTMLElement>(CENTER_SELECTOR)): CenterFreeze {
  let phase: CenterFreezePhase = CenterFreezePhase.Idle;
  let node: HTMLElement | null = null;
  const send = (event: CenterFreezeEvent): void => {
    const next = reduceCenterFreeze(phase, event);
    if (next === phase) return;
    const was = phase;
    phase = next;
    if (was === CenterFreezePhase.Idle || node === null) {
      node = find();
    }
    if (node === null) return;
    if (next === CenterFreezePhase.Frozen) {
      node.style.setProperty(CENTER_FROZEN_WIDTH_VARIABLE, `${node.getBoundingClientRect().width}px`); // one measure per drag
      node.setAttribute(CENTER_FROZEN_ATTRIBUTE, "true");
      probeCount(ProbeCounter.CenterFreeze);
    } else if (was === CenterFreezePhase.Frozen) {
      node.removeAttribute(CENTER_FROZEN_ATTRIBUTE);
      node.style.removeProperty(CENTER_FROZEN_WIDTH_VARIABLE);
      probeCount(ProbeCounter.CenterRelease);
    }
    if (next === CenterFreezePhase.Idle) {
      node.removeAttribute(CENTER_RESIZING_ATTRIBUTE);
      node = null;
    } else {
      node.setAttribute(CENTER_RESIZING_ATTRIBUTE, "true");
    }
  };
  const onWindowResize = (): void => send(CenterFreezeEvent.WindowResize);
  window.addEventListener("resize", onWindowResize);
  const offHold = subscribeResizeHold((state) => send(state === ResizeHoldState.Holding ? CenterFreezeEvent.HoldBegin : CenterFreezeEvent.HoldEnd));
  const offCenter = subscribeCenterResize((active) => send(active ? CenterFreezeEvent.CenterBegin : CenterFreezeEvent.CenterEnd));
  if (isResizeHolding()) send(CenterFreezeEvent.HoldBegin);
  if (isCenterResizing()) send(CenterFreezeEvent.CenterBegin);
  return {
    phase: () => phase,
    dispose() {
      offHold();
      offCenter();
      window.removeEventListener("resize", onWindowResize);
      send(CenterFreezeEvent.HoldEnd); // an unmount mid-drag leaves the center as it was
    },
  };
}
