import { useEffect, useRef } from "react";
import type { CSSProperties, ReactNode } from "react";

import { Sidebar, SidebarProvider, SidebarRail, useSidebar } from "@/components/ui/sidebar";
import { useHashPath } from "../router/Router";
import { createCenterFreeze } from "../lib/CenterFreeze";
import { takeSheetKeep } from "./SheetKeep";
import "./shell-surfaces.css";

/**
 * The sheet (under 768 px) closes when the path changes, whichever sidebar is drawn (a route may bring its own). Not on mount (the sidebar mounts as the sheet
 * opens), and not on a change of the setter (it changes with the open state): only the path is compared.
 */
function CloseSheetOnNavigate() {
  const path = useHashPath();
  const { setOpenMobile } = useSidebar();
  const shown = useRef(path);
  const closeSheet = useRef(setOpenMobile);
  closeSheet.current = setOpenMobile;
  useEffect(() => {
    if (shown.current !== path) {
      shown.current = path;
      if (!takeSheetKeep(path)) closeSheet.current(false);
    }
  }, [path]);
  return null;
}

/** The frame of the shell: the sidebar provider, the left sidebar slot, the main area, the right sidebar slot, and the overlays (children) after them. */
export function ShellFrame({ before, navigation, navigationWidth = 0, settingsActive = false, left, main, right, children }: { before?: ReactNode; navigation?: ReactNode; navigationWidth?: number; settingsActive?: boolean; left: ReactNode; main: ReactNode; right: ReactNode; children?: ReactNode }) {
  return (
    <SidebarProvider settingsActive={settingsActive} className="desktop-shell h-svh min-h-0 overflow-hidden" style={{ "--shell-navigation-width": `${navigationWidth}px` } as CSSProperties}>
      <ShellFrameContents before={before} navigation={navigation} left={left} main={main} right={right}>{children}</ShellFrameContents>
    </SidebarProvider>
  );
}

function ShellFrameContents({ before, navigation, left, main, right, children }: { before?: ReactNode; navigation?: ReactNode; left: ReactNode; main: ReactNode; right: ReactNode; children?: ReactNode }) {
  const { isMobile, openMobile } = useSidebar();
  useEffect(() => createCenterFreeze().dispose, []); // the center is frozen during a left or rail drag
  return (
    <>
      <CloseSheetOnNavigate />
      {before}
      {navigation !== undefined && isMobile && openMobile ? <div className="w-10 shrink-0" aria-hidden="true" /> : navigation}
      <Sidebar>
        <div className="flex h-full min-h-0">
          {isMobile && openMobile ? navigation : null}
          <div data-slot="sidebar-body" className="flex min-h-0 min-w-0 flex-1 flex-col">{left}</div>
        </div>
        <SidebarRail />
      </Sidebar>
      {main}
      {right}
      {children}
    </>
  );
}
