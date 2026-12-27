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

export const WINDOW_CONTROLS_WIDTH = "calc(3 * var(--chrome-height))";
export const WINDOW_DRAG_GUTTER = "24px";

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

/** Standalone screens have no ShellFrame to own the desktop title bar. */
export function StartupTitleBar({ api, shellMounted = false }: { api?: WindowApi | null; shellMounted?: boolean }) {
  const frame = useWindowFrame();
  return (
    <>
      {frame.kind === WindowFrameKind.Custom ? (
        <header data-startup-title data-tauri-drag-region="" className="fixed top-0 left-0 z-50 flex h-(--chrome-height) items-center border-b bg-background px-3 text-xs text-muted-foreground select-none" style={{ right: WINDOW_CONTROLS_WIDTH }}>
          <span className="pointer-events-none truncate">Agent Harness</span>
        </header>
      ) : null}
      {shellMounted ? null : <WindowControls api={api} />}
    </>
  );
}

export function WindowControlsSpace({ className }: { className?: string }) {
  const frame = useWindowFrame();
  if (frame.kind !== WindowFrameKind.Custom) return null;
  return <div data-window-controls-space data-tauri-drag-region="" aria-hidden="true" className={cn("h-(--chrome-height) shrink-0", className)} style={{ width: `calc(${WINDOW_CONTROLS_WIDTH} + ${WINDOW_DRAG_GUTTER})` }} />;
}

export function RightEdgeSpace({ className }: { className?: string }) {
  const { state, available } = useRightSidebar();
  return available && state.phase !== RightSidebarPhase.Closed ? null : <WindowControlsSpace className={className} />;
}
