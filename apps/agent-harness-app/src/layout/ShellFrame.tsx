import { useEffect, useRef } from "react";
import type { ReactNode } from "react";

import { Sidebar, SidebarProvider, SidebarRail, useSidebar } from "@/components/ui/sidebar";
import { useHashPath } from "../router/Router";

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
      closeSheet.current(false);
    }
  }, [path]);
  return null;
}

/** The frame of the shell: the sidebar provider, the left sidebar slot, the main area, the right sidebar slot, and the overlays (children) after them. */
export function ShellFrame({ before, left, main, right, children }: { before?: ReactNode; left: ReactNode; main: ReactNode; right: ReactNode; children?: ReactNode }) {
  return (
    <SidebarProvider className="h-svh min-h-0 overflow-hidden">
      <CloseSheetOnNavigate />
      {before}
      <Sidebar>
        {left}
        <SidebarRail />
      </Sidebar>
      {main}
      {right}
      {children}
    </SidebarProvider>
  );
}
