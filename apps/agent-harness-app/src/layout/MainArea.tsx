import type { ReactNode } from "react";
import { Suspense } from "react";

import { SidebarInset, SidebarTrigger } from "@/components/ui/sidebar";
import { Skeleton } from "@/components/ui/skeleton";
import { cn } from "cn";
import { MainSidebarToggle } from "./MainSidebarToggle";

/** The gutters of a page: a padded route's wrapper has them, a full-bleed route lays out its own. */
export const PAGE_GUTTERS = "px-4 sm:px-6 lg:px-8";

/** What a screen shows while its code loads. A full-bleed route has no wrapper padding, so its skeleton carries the page's gutters itself. */
export function ScreenSkeleton({ fullBleed }: { fullBleed: boolean }) {
  return (
    <div className={cn("flex flex-col gap-4", fullBleed && `${PAGE_GUTTERS} py-4`)} role="status" aria-label="Loading" data-slot="screen-skeleton">
      <Skeleton className="h-7 w-48" />
      <Skeleton className="h-24 w-full" />
      <Skeleton className="h-40 w-full" />
    </div>
  );
}

/** Routed pages share their title band; full-bleed workspaces own their desktop tab band. */
export function MainArea({ title, fullBleed, outlet, pending = false }: { title: string; fullBleed: boolean; outlet: ReactNode; pending?: boolean }) {
  return (
    <SidebarInset className="min-h-0 min-w-0 overflow-hidden">
      {/* Under 768 px the sidebar is a sheet: this bar is the way to open it (the window is never narrower than 720 px). */}
      <header data-main-mobile-header className={cn("flex h-(--chrome-height) shrink-0 items-center gap-2 border-b px-2", fullBleed ? "md:hidden" : "md:hidden lg:flex")}>
        <SidebarTrigger className="size-(--chrome-control-height) md:hidden" aria-label="Open the menu" />
        {!fullBleed ? <MainSidebarToggle /> : null}
        <span className="min-w-0 truncate text-sm font-semibold">{title}</span>
      </header>
      <div inert={pending} aria-busy={pending} className={fullBleed ? "flex min-h-0 min-w-0 flex-1 flex-col" : `main-surface routed-surface min-h-0 min-w-0 flex-1 overflow-auto ${PAGE_GUTTERS} py-4`}>
        <Suspense fallback={<ScreenSkeleton fullBleed={fullBleed} />}>{outlet}</Suspense>
      </div>
    </SidebarInset>
  );
}
