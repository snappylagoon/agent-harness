import type { ReactNode } from "react";
import { Suspense, lazy, useEffect } from "react";

import { Button } from "@/components/ui/button";
import { Toaster } from "@/components/ui/sonner";
import { useBusInvalidation } from "../features/events/useBusInvalidation";
import { InspectHost } from "../features/inspect/InspectHost";
import { NavigationPhase, displayedNavigation } from "../features/navigation/State";
import { WorkspaceRouteKind, parseWorkspaceRoute } from "../features/navigation/Routes";
import { useWorkspaceNavigation } from "../features/navigation/WorkspaceNavigation";
import { NotificationSync } from "../features/notifications/Inbox";
import { WindowControls } from "../features/shell/WindowControls";
import { SidebarFrame } from "../features/sidebar/SidebarFrame";
import { FloatingLayer } from "../features/surfaces/FloatingLayer";
import { ComputerStopControl } from "../features/computer/ComputerStopControl";
import { RightSidebar } from "../features/surfaces/RightSidebar";
import { ErrorBoundary } from "../lib/ErrorBoundary";
import type { RouteDef } from "../router/Router";
import { forgetPlace, matchRoute, navigate, rememberPlace, useHashPath } from "../router/Router";
import { PLUGIN_ROUTE_PREFIX } from "../router/Routes";
import { MainArea, PAGE_GUTTERS, ScreenSkeleton } from "./MainArea";
import { ShellFrame } from "./ShellFrame";
import { ShellNavigation, useShellNavigationWidth } from "./ShellNavigation";

// The palette (cmdk and its dialog) is a separate chunk, loaded right after the first paint.
const CommandPalette = lazy(() => import("../features/palette/CommandPalette").then((module) => ({ default: module.CommandPalette })));

// The frame every screen is drawn in: global shell navigation, the shadcn content Sidebar (search, the session list, the icon bar of the route table
// below), the outlet, the command palette (Ctrl or Cmd + K) and the toasts. The shell also mounts the notification sync (the bus subscription, the presence and
// the OS notice), so the inbox badge and the system notice work whichever screen is open.

export { PAGE_GUTTERS,ScreenSkeleton };

export function Shell({ routes, home }: { routes: readonly RouteDef[]; home: string }) {
  const path = useHashPath();
  const navigation = useWorkspaceNavigation();
  const displayed = navigation === null ? null : displayedNavigation(navigation.state);
  const acceptedPath = displayed?.target ?? path;
  const [railWidth, setRailWidth] = useShellNavigationWidth();
  useBusInvalidation();

  const match = matchRoute(routes, acceptedPath);
  // a path drawn with the shared sidebar is where Back of a screen with its own sidebar (the settings) goes
  const ownSidebar = match?.route.sidebar !== undefined;
  useEffect(() => forgetPlace, []);
  useEffect(() => {
    if (match !== null && (!ownSidebar || match.route.id === "projects")) {
      rememberPlace(acceptedPath); // the accepted one: `path` already names the settings while the workspace behind it still shows
    }
  }, [acceptedPath, match, ownSidebar]);
  useEffect(() => {
    if (path === "/" && navigation === null) {
      navigate(home);
    }
  }, [path, home, navigation]);

  const fullBleed = match?.route.fullBleed === true;
  let outlet: ReactNode;
  if (match !== null) {
    outlet = match.route.element(match.params);
    // A plugin's route (its own, or a panel under /x/) renders inside a boundary of its own: it fails alone, and says whose it is.
    const owner = match.route.owner ?? (match.route.path.startsWith(PLUGIN_ROUTE_PREFIX) ? match.params["owner"] : undefined);
    if (owner !== undefined) {
      outlet = (
        <ErrorBoundary key={path} label={`The page of plugin "${owner}" failed while rendering`} fallback={() => <p className="text-sm text-muted-foreground">The page of plugin "{owner}" stopped working.</p>}>
          {outlet}
        </ErrorBoundary>
      );
    }
  } else {
    outlet = path === "/" ? null : <p className="text-sm text-muted-foreground">There is no page at {path}.</p>;
  }
  if (navigation !== null && navigation.state.phase !== NavigationPhase.Ready && displayed === null) {
    const phase = navigation.state.phase;
    outlet = phase === NavigationPhase.Resolving ? <p role="status" className="p-4 text-sm text-muted-foreground">Opening workspace...</p> : <div role="alert" className="flex flex-col items-start gap-3 p-4 text-sm"><p>{phase === NavigationPhase.Missing ? "This session or project no longer exists." : "The workspace could not be loaded."}</p><Button variant="outline" onClick={navigation.retry}>Retry</Button><Button variant="ghost" onClick={() => navigate(home)}>Open Chats</Button></div>;
  }

  return (
    <ShellFrame
      navigation={<ShellNavigation routes={routes} home={home} width={railWidth} onWidthChange={setRailWidth} />}
      navigationWidth={railWidth}
      settingsActive={match?.route.id === "settings"}
      before={<NotificationSync />}
      left={navigation !== null && displayed === null ? null : match?.route.sidebar === undefined ? <SidebarFrame routes={routes} /> : <match.route.sidebar />}
      main={<MainArea title={match?.route.title ?? "Agent Harness"} fullBleed={fullBleed} workspaceHeader={parseWorkspaceRoute(acceptedPath).kind === WorkspaceRouteKind.Workspace} outlet={outlet} pending={navigation?.state.phase === NavigationPhase.Resolving} />}
      right={<RightSidebar />}
    >
      <Suspense fallback={null}>
        <CommandPalette routes={routes} />
      </Suspense>
      <InspectHost />
      <FloatingLayer />
      <ComputerStopControl />
      <Toaster />
      <WindowControls />
    </ShellFrame>
  );
}
