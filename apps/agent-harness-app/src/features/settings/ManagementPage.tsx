import type { HTMLAttributes, ReactNode } from "react";

import { FadeScroll } from "@/components/ui/fade-scroll";
import { PAGE_GUTTERS } from "../../layout/MainArea";
import { RightEdgeSpace } from "../shell/WindowControls";
import { dragRegionProps } from "../shell/WindowFrame";
import { useWindowFrame } from "../shell/WindowFrameState";


export function ManagementPage({
  title,
  about,
  headingId,
  panel,
  feather = false,
  children,
}: {
  readonly title: string;
  readonly about?: string;
  readonly headingId?: string;
  readonly panel?: HTMLAttributes<HTMLDivElement>;
  readonly feather?: boolean;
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
      <div className="main-surface headed-surface flex min-h-0 flex-1 flex-col">
        <FadeScroll {...panel} enabled={feather} gutter="auto" className={`settings-body flex min-h-0 flex-1 flex-col overflow-auto ${PAGE_GUTTERS} py-6`}>
          <div className="settings-page mx-auto w-full max-w-5xl">{children}</div>
        </FadeScroll>
      </div>
    </div>
  );
}
