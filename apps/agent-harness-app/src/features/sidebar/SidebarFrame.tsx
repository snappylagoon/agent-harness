import { SearchIcon, SquarePenIcon } from "lucide-react";
import { useState } from "react";

import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { SidebarFooter, SidebarHeader } from "@/components/ui/sidebar";
import { Link, matchRoute, useHashPath } from "../../router/Router";
import type { RouteDef } from "../../router/Router";
import { NEW_SESSION_PATH } from "../../screens/sessions/paths";
import { InboxButton } from "../notifications/Inbox";
import { SEGMENT_LABEL, SEGMENTS, SidebarSegment, markSegmentChosen, useCurrentProject, useSidebarSegment } from "./CurrentProject";
import { NavBar } from "./NavBar";
import { ProjectSelector } from "./ProjectSelector";
import { useScopeFollowsSession } from "./ScopeFollow";
import { SessionList } from "./SessionList";
import { Tip } from "./Tip";
import { getFocusedPane } from "../layout/FocusedPane";

// Chats and Projects share one scrolling session list; Projects adds its project selector.

/** Focus the landing's composer once it is on the page (the landing also focuses it itself when it opens). */
const COMPOSER = 'textarea[aria-label="Message"]';
const focusComposer = (): void => {
  // In a dock the composer of the focused pane; anywhere else the one on the page.
  window.setTimeout(() => {
    const pane = getFocusedPane();
    const inPane = pane === null ? null : document.querySelector<HTMLElement>(`[data-pane-id="${pane.replace(/["\\]/g, "\\$&")}"] ${COMPOSER}`);
    (inPane ?? document.querySelector<HTMLElement>(COMPOSER))?.focus();
  }, 0);
};

export function SidebarFrame({ routes }: { routes: readonly RouteDef[] }) {
  const path = useHashPath();
  const [query, setQuery] = useState("");
  const [segment, setSegment] = useSidebarSegment();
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
      <SidebarHeader className="gap-2 p-2">
        <ToggleGroup
          variant="outline"
          size="sm"
          spacing={0}
          aria-label="Sidebar list"
          className="w-full"
          value={[segment]}
          onValueChange={(next) => {
            const [picked] = next;
            if (picked !== undefined && picked !== segment) {
              markSegmentChosen();
              setSegment(picked as SidebarSegment);
            }
          }}
        >
          {SEGMENTS.map((one) => (
            <ToggleGroupItem key={one} value={one} className="flex-1">
              {SEGMENT_LABEL[one]}
            </ToggleGroupItem>
          ))}
        </ToggleGroup>
        <div className="flex items-center gap-1">
          <label className="relative flex min-w-0 flex-1 items-center">
            <SearchIcon className="pointer-events-none absolute left-2 size-4 text-muted-foreground" aria-hidden="true" />
            <input
              type="search"
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              placeholder="Search"
              aria-label="Search session list"
              autoComplete="off"
              className="h-8 w-full rounded-lg border border-transparent bg-transparent pr-2 pl-8 text-sm outline-none placeholder:text-muted-foreground hover:bg-sidebar-accent focus-visible:border-sidebar-ring focus-visible:bg-sidebar-accent"
            />
          </label>
          <Tip label="New chat" side="bottom">
            <Link
              to={NEW_SESSION_PATH}
              aria-label="New chat"
              onClick={focusComposer}
              className="inline-flex size-8 shrink-0 items-center justify-center rounded-lg text-muted-foreground outline-none hover:bg-sidebar-accent hover:text-foreground focus-visible:ring-3 focus-visible:ring-sidebar-ring/50"
            >
              <SquarePenIcon className="size-4" aria-hidden="true" />
            </Link>
          </Tip>
          <InboxButton />
        </div>
      </SidebarHeader>
      <div data-slot="sidebar-chats" className="min-h-0 flex-1 overflow-y-auto">
        {chats}
      </div>
      {projects ? (
        <div className="border-t p-2">
          <ProjectSelector />
        </div>
      ) : null}
      <SidebarFooter className="gap-2 border-t">
        <NavBar routes={routes} />
      </SidebarFooter>
    </>
  );
}
