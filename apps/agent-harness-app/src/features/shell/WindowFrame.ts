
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

export function windowButtons(frame: WindowFrame): readonly WindowButton[] {
  if (frame.kind !== WindowFrameKind.Custom) return [];
  return [WindowButton.Minimize, frame.maximized ? WindowButton.Restore : WindowButton.Maximize, WindowButton.Close];
}

export function dragRegionProps(frame: WindowFrame, reach: "self" | "deep" = "self"): { "data-tauri-drag-region"?: "" | "deep" } {
  if (frame.kind !== WindowFrameKind.Custom) return {};
  return { "data-tauri-drag-region": reach === "deep" ? "deep" : "" };
}
