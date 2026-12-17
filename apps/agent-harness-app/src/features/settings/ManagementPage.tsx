import type { HTMLAttributes, ReactNode } from "react";

import { PAGE_GUTTERS } from "../../layout/MainArea";
import { RightEdgeSpace } from "../shell/WindowControls";
import { dragRegionProps } from "../shell/WindowFrame";
import { useWindowFrame } from "../shell/WindowFrameState";

// The frame of a management page, shared by the settings screen and the Projects page: a title row (the title, then what the page is for in a muted line) on the
// chrome height, and below it the inset, rounded surface that scrolls, with the content in a column of readable width. The `settings` class is what the desktop
// shell's surface rules (layout/shell-surfaces.css) look for.

export function ManagementPage({
  title,
  about,
  headingId,
  panel,
  children,
}: {
  readonly title: string;
  readonly about?: string;
  readonly headingId?: string;
  /** The attributes of the scrolling panel (the settings screen makes it the tab panel). */
  readonly panel?: HTMLAttributes<HTMLDivElement>;
  readonly children: ReactNode;
}) {
  const frame = useWindowFrame();
  return (
    <div className="settings flex min-h-0 flex-1 flex-col">
      <header {...dragRegionProps(frame, "deep")} className="flex h-(--chrome-height) shrink-0 items-center gap-3 overflow-hidden border-b px-1">
        <h2 className="max-w-full shrink-0 truncate text-sm font-semibold" id={headingId} title={title}>
          {title}
        </h2>
        {about === undefined ? null : (
          <p className="min-w-0 truncate text-sm text-muted-foreground" title={about}>
            {about}
          </p>
        )}
        <RightEdgeSpace className="ml-auto -mr-1" />
      </header>
      <div {...panel} className={`main-surface headed-surface settings-body flex min-h-0 flex-1 flex-col overflow-auto ${PAGE_GUTTERS} py-6`}>
        <div className="settings-page mx-auto w-full max-w-5xl">{children}</div>
      </div>
    </div>
  );
}
