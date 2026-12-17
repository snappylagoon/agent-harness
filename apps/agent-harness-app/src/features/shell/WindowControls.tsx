import { CopyIcon, MinusIcon, SquareIcon, XIcon } from "lucide-react";
import { useEffect, useMemo } from "react";

import { cn } from "cn";
import type { WindowApi } from "../../native/WindowApi";
import { tauriWindowApi } from "../../native/WindowApi";
import { RightSidebarPhase, useRightSidebar } from "../surfaces/RightSidebarState";
import { WindowButton, WindowFrameKind, windowButtons } from "./WindowFrame";
import { followWindowFrame, refreshWindowFrame, useWindowFrame } from "./WindowFrameState";

const BUTTONS: Record<WindowButton, { label: string; Icon: typeof MinusIcon }> = {
  [WindowButton.Minimize]: { label: "Minimize", Icon: MinusIcon },
  [WindowButton.Maximize]: { label: "Maximize", Icon: SquareIcon },
  [WindowButton.Restore]: { label: "Restore", Icon: CopyIcon },
  [WindowButton.Close]: { label: "Close", Icon: XIcon },
};

/** Room the three buttons take at the right edge of the top row: each is one chrome row wide. */
export const WINDOW_CONTROLS_WIDTH = "calc(3 * var(--chrome-height))";
/** A strip left of the buttons that stays free to grab, when a row has no other empty space. */
export const WINDOW_DRAG_GUTTER = "24px";

/**
 * The window buttons of a window with no native title bar, laid over the right end of the top row (the row reserves the room with `WindowControlsSpace`).
 * It probes the window once; with a native frame, or without Tauri (the browser, the demo), it draws nothing.
 */
export function WindowControls({ api: given }: { api?: WindowApi | null }) {
  const api = useMemo(() => (given === undefined ? tauriWindowApi() : given), [given]);
  const frame = useWindowFrame();
  useEffect(() => (api === null ? undefined : followWindowFrame(api)), [api]);
  const buttons = windowButtons(frame);
  if (api === null || frame.kind !== WindowFrameKind.Custom) return null;
  const run = (button: WindowButton): void => {
    const done = button === WindowButton.Minimize ? api.minimize() : button === WindowButton.Close ? api.close() : api.toggleMaximize();
    void done.then(() => refreshWindowFrame(api), () => undefined);
  };
  return (
    <div data-window-controls data-maximized={frame.maximized} role="group" aria-label="Window controls" className="fixed top-0 right-0 z-50 flex h-(--chrome-height) shrink-0 text-sidebar-foreground" style={{ width: WINDOW_CONTROLS_WIDTH }}>
      {buttons.map((button) => {
        const { label, Icon } = BUTTONS[button];
        return (
          <button
            key={button}
            type="button"
            aria-label={label}
            data-window-button={button}
            onClick={() => run(button)}
            className={cn("flex h-full w-(--chrome-height) shrink-0 items-center justify-center text-muted-foreground outline-none transition-colors focus-visible:ring-2 focus-visible:ring-sidebar-ring/60 focus-visible:ring-inset [&>svg]:size-3.5", button === WindowButton.Close ? "hover:bg-[#e81123] hover:text-white focus-visible:bg-[#e81123] focus-visible:text-white" : "hover:bg-sidebar-accent hover:text-sidebar-accent-foreground")}
          >
            <Icon aria-hidden="true" />
          </button>
        );
      })}
    </div>
  );
}

/**
 * The room of the window buttons in a row that reaches the right edge: as wide as the three buttons plus a drag strip, drawn only when the app draws them. It is also a drag area (a press
 * on the strip next to the buttons moves the window).
 */
export function WindowControlsSpace({ className }: { className?: string }) {
  const frame = useWindowFrame();
  if (frame.kind !== WindowFrameKind.Custom) return null;
  return <div data-window-controls-space data-tauri-drag-region="" aria-hidden="true" className={cn("h-(--chrome-height) shrink-0", className)} style={{ width: `calc(${WINDOW_CONTROLS_WIDTH} + ${WINDOW_DRAG_GUTTER})` }} />;
}

/** The same room at the end of a row of the main area: only while no right sidebar column is open (an open column holds the right edge, and reserves the room in its own header). */
export function RightEdgeSpace({ className }: { className?: string }) {
  const { state, available } = useRightSidebar();
  return available && state.phase !== RightSidebarPhase.Closed ? null : <WindowControlsSpace className={className} />;
}
