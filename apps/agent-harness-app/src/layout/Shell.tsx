import { Suspense, lazy, useEffect } from "react";
import type { ReactNode } from "react";

import { Toaster } from "@/components/ui/sonner";
import { ErrorBoundary } from "../lib/ErrorBoundary";
import { InspectHost } from "../features/inspect/InspectHost";
import { useBusInvalidation } from "../features/events/useBusInvalidation";
import { NotificationSync } from "../features/notifications/Inbox";
import { FloatingLayer } from "../features/surfaces/FloatingLayer";
import { RightSidebar } from "../features/surfaces/RightSidebar";
import { SidebarFrame } from "../features/sidebar/SidebarFrame";
import { forgetPlace, matchRoute, navigate, rememberPlace, useHashPath } from "../router/Router";
import type { RouteDef } from "../router/Router";
import { PLUGIN_ROUTE_PREFIX } from "../router/Routes";
import { MainArea, PAGE_GUTTERS, ScreenSkeleton } from "./MainArea";
import { ShellFrame } from "./ShellFrame";
import { ShellNavigation, useShellNavigationWidth } from "./ShellNavigation";

// The palette (cmdk and its dialog) is a separate chunk, loaded right after the first paint.
const CommandPalette = lazy(() => import("../features/palette/CommandPalette").then((module) => ({ default: module.CommandPalette })));

// The frame every screen is drawn in: global shell navigation, the shadcn content Sidebar (search, the session list, the icon bar of the route table
// below), the outlet, the command palette (Ctrl or Cmd + K) and the toasts. The shell also mounts the notification sync (the bus subscription, the presence and
// the OS notice), so the inbox badge and the system notice work whichever screen is open.

export { PAGE_GUTTERS, ScreenSkeleton };

export function Shell({ routes, home }: { routes: readonly RouteDef[]; home: string }) {
  const path = useHashPath();
  const [railWidth, setRailWidth] = useShellNavigationWidth();
  useBusInvalidation();

  const match = matchRoute(routes, path);
  // a path drawn with the shared sidebar is where Back of a screen with its own sidebar (the settings) goes
  const ownSidebar = match?.route.sidebar !== undefined;
  useEffect(() => forgetPlace, []);
  useEffect(() => {
    if (match !== null && !ownSidebar) {
      rememberPlace(path);
    }
  }, [path, match, ownSidebar]);
  useEffect(() => {
    if (path === "/") {
      navigate(home);
    }
  }, [path, home]);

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

  return (
    <ShellFrame
      navigation={<ShellNavigation routes={routes} home={home} width={railWidth} onWidthChange={setRailWidth} />}
      navigationWidth={railWidth}
      before={<NotificationSync />}
      left={match?.route.sidebar === undefined ? <SidebarFrame routes={routes} /> : <match.route.sidebar />}
      main={<MainArea title={match?.route.title ?? "Agent Harness"} fullBleed={fullBleed} outlet={outlet} />}
      right={<RightSidebar />}
    >
      <Suspense fallback={null}>
        <CommandPalette routes={routes} />
      </Suspense>
      <InspectHost />
      <FloatingLayer />
      <Toaster />
    </ShellFrame>
  );
}
