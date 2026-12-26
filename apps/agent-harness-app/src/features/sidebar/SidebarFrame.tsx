import { useLocalization } from "@agent-harness/i18n/react";
import { SearchIcon } from "lucide-react";
import { useState } from "react";

import { FadeScroll } from "@/components/ui/fade-scroll";
import { SidebarFooter, SidebarHeader } from "@/components/ui/sidebar";
import type { RouteDef } from "../../router/Router";
import { matchRoute, useHashPath } from "../../router/Router";
import { dragRegionProps } from "../shell/WindowFrame";
import { useWindowFrame } from "../shell/WindowFrameState";
import { useResolvedSession } from "../navigation/WorkspaceNavigation";
import { useSidebarProject } from "./CurrentProject";
import { NavBar } from "./NavBar";
import { ProjectSelector } from "./ProjectSelector";
import { SessionList, StatusLabelsButton } from "./SessionList";
import { AccountUsageButton } from "../cost/AccountUsage";


export function SidebarFrame({ routes }: { routes: readonly RouteDef[] }) {
  const { engine } = useLocalization();
  const frame = useWindowFrame();
  const path = useHashPath();
  const [query, setQuery] = useState("");
  const projectId = useSidebarProject();
  const projects = projectId !== null;
  const match = matchRoute(routes, path);
  const currentId = useResolvedSession() ?? null;

  const chats =
    projects && projectId === null ? (
      <p className="px-4 py-3 text-sm text-muted-foreground">{engine.t("app.sidebar.selectProjectHint")}</p>
    ) : (
      <SessionList query={query} currentId={currentId} projectId={projectId} />
    );

  return (
    <>
      <SidebarHeader {...dragRegionProps(frame, "deep")}>
        <div className="flex w-full min-w-0 items-center gap-1" {...dragRegionProps(frame, "deep")}>
          <label className="relative flex min-w-0 flex-1 items-center">
            <SearchIcon className="pointer-events-none absolute left-2 size-4 text-muted-foreground" aria-hidden="true" />
            <input
              type="search"
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              placeholder={engine.t("app.sidebar.search")}
              aria-label={engine.t("app.sidebar.searchSessions")}
              autoComplete="off"
              className="h-(--chrome-control-height) w-full rounded-lg border border-transparent bg-transparent pr-2 pl-8 text-sm outline-none placeholder:text-muted-foreground hover:bg-sidebar-accent focus-visible:border-sidebar-ring focus-visible:bg-sidebar-accent focus-visible:ring-[3px] focus-visible:ring-inset focus-visible:ring-ring/50"
            />
          </label>
          <StatusLabelsButton />
        </div>
      </SidebarHeader>
      <FadeScroll data-slot="sidebar-chats" gutter="auto" className="min-h-0 flex-1 overflow-y-auto">
        {chats}
      </FadeScroll>
      {projects ? <SidebarFooter data-project-selector-row className="border-t">
        <ProjectSelector />
      </SidebarFooter> : null}
      <SidebarFooter className="border-t"><AccountUsageButton /></SidebarFooter>
      <SidebarFooter className="overflow-x-auto overflow-y-hidden border-t [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
        <NavBar routes={routes} />
      </SidebarFooter>
    </>
  );
}
