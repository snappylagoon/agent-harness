import { useState } from "react";
import type { CSSProperties, ReactNode } from "react";

import { useHeight } from "../../lib/useHeight";


export const CHAT_CONTAINER = "@container/chat";
export const CHAT_GUTTERS = "px-4 @xl/chat:px-6 @3xl/chat:px-8";

export function useDock() {
  const [element, setElement] = useState<HTMLDivElement | null>(null);
  return { ref: setElement, height: useHeight(element) };
}

export const dockPadding = (height: number): CSSProperties => ({ paddingBottom: height + 16, scrollPaddingBottom: height + 16 });

export function ComposerDock({ dockRef, children }: { dockRef: (element: HTMLDivElement | null) => void; children: ReactNode }) {
  return (
    <div ref={dockRef} data-slot="composer-dock" style={{ insetInlineEnd: "var(--scrollbar-gutter, 0px)" }} className={`pointer-events-none absolute inset-x-0 bottom-0 ${CHAT_GUTTERS}`}>
      <div className="bg-background pb-2 has-[[data-slot=composer-status-row]_button]:pb-1 [&>*]:pointer-events-auto">{children}</div>
    </div>
  );
}
