// The window frame of the desktop app. Where the window has no native title bar (decorations off, Windows), the top row of the shell is the title bar and the app draws
// the three window buttons. Elsewhere (the browser, the demo, a window that keeps its native frame) nothing is drawn.
//
//   state      event                  next
//   Probing    Probed(decorated=no)   Custom(maximized)
//   Probing    Probed(decorated=yes)  Native
//   Probing    ProbeFailed            Native
//   Custom     Resized(maximized)     Custom(maximized)
//   Native     any                    Native   (a stale event after the probe is ignored)

export const WindowFrameKind = { Probing: "probing", Native: "native", Custom: "custom" } as const;
export type WindowFrameKind = (typeof WindowFrameKind)[keyof typeof WindowFrameKind];

export type WindowFrame =
  | { readonly kind: typeof WindowFrameKind.Probing }
  | { readonly kind: typeof WindowFrameKind.Native }
  | { readonly kind: typeof WindowFrameKind.Custom; readonly maximized: boolean };

export const WindowFrameEventKind = { Probed: "probed", ProbeFailed: "probe_failed", Resized: "resized" } as const;
export type WindowFrameEvent =
  | { readonly kind: typeof WindowFrameEventKind.Probed; readonly decorated: boolean; readonly maximized: boolean }
  | { readonly kind: typeof WindowFrameEventKind.ProbeFailed }
  | { readonly kind: typeof WindowFrameEventKind.Resized; readonly maximized: boolean };

export const INITIAL_WINDOW_FRAME: WindowFrame = { kind: WindowFrameKind.Probing };

export function reduceWindowFrame(frame: WindowFrame, event: WindowFrameEvent): WindowFrame {
  switch (event.kind) {
    case WindowFrameEventKind.Probed:
      if (frame.kind !== WindowFrameKind.Probing) return frame;
      return event.decorated ? { kind: WindowFrameKind.Native } : { kind: WindowFrameKind.Custom, maximized: event.maximized };
    case WindowFrameEventKind.ProbeFailed:
      return frame.kind === WindowFrameKind.Probing ? { kind: WindowFrameKind.Native } : frame;
    case WindowFrameEventKind.Resized:
      return frame.kind === WindowFrameKind.Custom && frame.maximized !== event.maximized ? { ...frame, maximized: event.maximized } : frame;
  }
}

export const WindowButton = { Minimize: "minimize", Maximize: "maximize", Restore: "restore", Close: "close" } as const;
export type WindowButton = (typeof WindowButton)[keyof typeof WindowButton];

/** The buttons drawn at the right edge, in order: the middle one is Restore while the window is maximized. Empty when the app does not draw the frame. */
export function windowButtons(frame: WindowFrame): readonly WindowButton[] {
  if (frame.kind !== WindowFrameKind.Custom) return [];
  return [WindowButton.Minimize, frame.maximized ? WindowButton.Restore : WindowButton.Maximize, WindowButton.Close];
}

/**
 * The attributes of a drag area. Tauri starts a window drag on a press of an element that carries the bare attribute, and only when that element itself is
 * the target (its children do not inherit it); a double press toggles maximize. A button, a link, an input or a tab (role) is never a drag area, with or
 * without the attribute on its parent. "deep" makes every part of the area a drag area except the controls inside it (a button, a link, an input or a role of tab, menuitem and the like still block it). Native frame: no attribute, so the area has no drag behavior.
 */
export function dragRegionProps(frame: WindowFrame, reach: "self" | "deep" = "self"): { "data-tauri-drag-region"?: "" | "deep" } {
  if (frame.kind !== WindowFrameKind.Custom) return {};
  return { "data-tauri-drag-region": reach === "deep" ? "deep" : "" };
}
