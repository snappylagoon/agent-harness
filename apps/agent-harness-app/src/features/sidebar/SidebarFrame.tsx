import { SearchIcon } from "lucide-react";
import { useState } from "react";

import { SidebarFooter, SidebarHeader } from "@/components/ui/sidebar";
import { matchRoute, useHashPath } from "../../router/Router";
import type { RouteDef } from "../../router/Router";
import { SidebarSegment, useCurrentProject, useSidebarSegment } from "./CurrentProject";
import { NavBar } from "./NavBar";
import { ProjectSelector } from "./ProjectSelector";
import { useScopeFollowsSession } from "./ScopeFollow";
import { SessionList } from "./SessionList";

// Chats and Projects share one scrolling session list; Projects adds its project selector.
// Global navigation lives in ShellNavigation; the content footer keeps Options, Usage and Theme.

export function SidebarFrame({ routes }: { routes: readonly RouteDef[] }) {
  const path = useHashPath();
  const [query, setQuery] = useState("");
  const [segment] = useSidebarSegment();
  const projects = segment === SidebarSegment.Projects;
  const [selected] = useCurrentProject();
  const projectId = projects ? selected : null;
  const match = matchRoute(routes, path);
  const currentId = match?.route.id === "chat" ? (match.params.id ?? null) : null;
  useScopeFollowsSession(currentId);

  // In Projects only the selected project's chats are listed; with none selected the pane asks for one (the chats with no project are the Chats segment)
  const chats =
    projects && projectId === null ? (
      <p className="px-4 py-3 text-sm text-muted-foreground">Select a project, or create one, to see its chats.</p>
    ) : (
      <SessionList query={query} currentId={currentId} projectId={projectId} />
    );

  return (
    <>
      <SidebarHeader>
        <div className="flex w-full min-w-0 items-center gap-1">
          <label className="relative flex min-w-0 flex-1 items-center">
            <SearchIcon className="pointer-events-none absolute left-2 size-4 text-muted-foreground" aria-hidden="true" />
            <input
              type="search"
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              placeholder="Search"
              aria-label="Search session list"
              autoComplete="off"
              className="h-(--chrome-control-height) w-full rounded-lg border border-transparent bg-transparent pr-2 pl-8 text-sm outline-none placeholder:text-muted-foreground hover:bg-sidebar-accent focus-visible:border-sidebar-ring focus-visible:bg-sidebar-accent"
            />
          </label>
        </div>
      </SidebarHeader>
      <div data-slot="sidebar-chats" className="min-h-0 flex-1 overflow-y-auto">
        {chats}
      </div>
      <SidebarFooter className="overflow-x-auto overflow-y-hidden border-t [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
        {projects ? <ProjectSelector /> : null}
        <NavBar routes={routes} />
      </SidebarFooter>
    </>
  );
}
