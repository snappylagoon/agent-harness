import { useEffect, useRef } from "react";

import { useRootScope } from "../sessions/RootSession";
import { NO_PROJECT, SidebarSegment, isSegmentChosen, useCurrentProject, useSidebarSegment } from "./CurrentProject";

// The sidebar scope follows the open session (docs/APP.md, "The scope follows the open session"): a chat opened by route, or a sub-agent's session,
// whose root chat is outside the list on screen switches the segment (and the project) so the list shows it, unless the person chose a segment in this visit.

export type ScopeInput = {
  /** The project the open session's root is bound to; null for a root with none. */
  readonly openProjectId: string | null;
  readonly segment: SidebarSegment;
  readonly selectedProjectId: string | null;
  /** The person picked a segment with the toggle in this visit. */
  readonly chosenThisVisit: boolean;
  /** The open session's root is known (false while it is being read, or when it cannot be). */
  readonly rootKnown: boolean;
};

export type ScopeChange = { readonly segment: SidebarSegment; readonly projectId: string | null };

/** No change (null), or the segment and project that show the open session's root. Chats lists only unbound chats; Projects lists only the selected project's. */
export function scopeFor({ openProjectId, segment, selectedProjectId, chosenThisVisit, rootKnown }: ScopeInput): ScopeChange | null {
  if (!rootKnown || chosenThisVisit) {
    return null;
  }
  if (openProjectId === null) {
    return segment === SidebarSegment.Chats ? null : { segment: SidebarSegment.Chats, projectId: selectedProjectId };
  }
  return segment === SidebarSegment.Projects && selectedProjectId === openProjectId ? null : { segment: SidebarSegment.Projects, projectId: openProjectId };
}

/** Apply `scopeFor` once per opened session id, so a later choice of the person is never fought. */
export function useScopeFollowsSession(sessionId: string | null): void {
  const [segment, setSegment] = useSidebarSegment();
  const [selected, setSelected] = useCurrentProject();
  const root = useRootScope(sessionId);
  const applied = useRef<string | null>(null);
  useEffect(() => {
    if (sessionId === null || !root.ready || applied.current === sessionId) {
      return;
    }
    applied.current = sessionId;
    const change = scopeFor({ openProjectId: root.projectId, segment, selectedProjectId: selected, chosenThisVisit: isSegmentChosen(), rootKnown: true });
    if (change === null) {
      return;
    }
    setSegment(change.segment);
    if (change.segment === SidebarSegment.Projects && change.projectId !== NO_PROJECT) {
      setSelected(change.projectId);
    }
  }, [sessionId, root.ready, root.projectId, segment, selected, setSegment, setSelected]);
}
