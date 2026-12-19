import { useState } from "react";
import type { CSSProperties, ReactNode } from "react";

import { useHeight } from "../../lib/useHeight";

// The composer sits over the bottom of the history (absolute, on the page background), so the history's scrollbar spans the whole panel.
// The history pads its bottom by the dock's measured height, so the last message can always be scrolled clear of it.

/** The chat column is a size container (`CHAT_CONTAINER`): what depends on its width (the gutters, the labels of the header, the composer toolbar) answers to the column, never to the window, so a pane of the dock and the full page look the same at the same width. */
export const CHAT_CONTAINER = "@container/chat";
export const CHAT_GUTTERS = "px-4 @xl/chat:px-6 @3xl/chat:px-8";

/** The dock element (a callback ref) and its height; the history uses `dockPadding(height)`. */
export function useDock() {
  const [element, setElement] = useState<HTMLDivElement | null>(null);
  return { ref: setElement, height: useHeight(element) };
}

/** Padding under the history, and the same scroll padding so a message scrolled into view stops above the composer. */
export const dockPadding = (height: number): CSSProperties => ({ paddingBottom: height + 16, scrollPaddingBottom: height + 16 });

/** The composer sits 8px above the bottom edge; with the status row (its chips have 32px of room around them) 4px, so the chips sit about 8px from it. The apron above the card (`chat-chrome.css`) answers to the history's scroll state and is off at the very end.
 * The outer box ignores the pointer (the history stays scrollable around the composer); the inner one is solid and takes it. */
export function ComposerDock({ dockRef, children }: { dockRef: (element: HTMLDivElement | null) => void; children: ReactNode }) {
  return (
    <div ref={dockRef} data-slot="composer-dock" style={{ insetInlineEnd: "var(--scrollbar-gutter, 0px)" }} className={`pointer-events-none absolute inset-x-0 bottom-0 ${CHAT_GUTTERS}`}>
      <div className="bg-background pb-2 has-[[data-slot=composer-status-row]_button]:pb-1 [&>*]:pointer-events-auto">{children}</div>
    </div>
  );
}
