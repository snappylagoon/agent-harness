import { QueryClientProvider } from "@tanstack/react-query";
import { useEffect, useMemo, useRef } from "react";

import { ClientProvider } from "./client/ClientProvider";
import { AutomationProvider } from "./features/automation/AutomationProvider";
import { createQueryClient } from "./client/Query";
import type { Connection } from "./connection/Connect";
import { useAttentionTitle } from "./features/attention/useWindowTitle";
import { WorkspaceNavigationProvider } from "./features/navigation/WorkspaceNavigation";
import { ThemeProvider } from "./features/theme/ThemeProvider";
import { AppLocalization } from "./features/localization/AppLocalization";
import { Shell } from "./layout/Shell";
import { NewSessionWarmup } from "./screens/sessions/NewSessionWarmup";
import type { RouteDef } from "./router/Router";
import { createRouteRegistry, useRouteList } from "./router/Routes";
import { HOME_PATH, routes } from "./routes";
import { registerBuiltins } from "./slots/Builtins";
import { SlotsProvider } from "./slots/Slot";
import { createSlotRegistry } from "./slots/Slots";
import { UiSync } from "./slots/Sync";

// The providers, in the order every screen relies on: localization, theme, the client (who to talk to), the query cache, then the shell and route table.
// `routes` and `home` are parameters so a test can mount a smaller table.

export const DEMO_SUFFIX = " (demo)";

/** The window title with the count of sessions that wait (dock on); mounted inside the providers it reads. */
function AttentionTitle({ demo }: { demo: boolean }) {
  const original = useRef(document.title.replace(DEMO_SUFFIX, ""));
  useAttentionTitle(demo ? `${original.current}${DEMO_SUFFIX}` : original.current);
  return null;
}

export function App({ connection, table = routes, home = HOME_PATH }: { connection: Connection; table?: readonly RouteDef[]; home?: string }) {
  const queryClient = useMemo(() => createQueryClient(), []);
  // Where `#/` goes: the chat the person left (dock on), else the new-chat landing. Read once, at mount; a table with its own `home` (a test) keeps it.
  // One route registry and one slot registry per mounted app, with the built-ins in them before the first render (an effect would draw the
  // sidebar empty once). The route registry is seeded from the table; the slot registry gets the app's own entries (the palette's actions).
  const routeRegistry = useMemo(() => createRouteRegistry(table), [table]);
  const routeList = useRouteList(routeRegistry);
  const slots = useMemo(() => {
    const registry = createSlotRegistry();
    registerBuiltins(registry);
    return registry;
  }, []);
  const value = useMemo(() => ({ client: connection.client, ai: connection.ai, mode: connection.mode, label: connection.label, swap: connection.swap }), [connection]);
  // Demo data must never be mistaken for real data: the window title says so (the sidebar no longer does).
  useEffect(() => {
    const base = document.title.replace(DEMO_SUFFIX, "");
    document.title = connection.mode === "demo" ? `${base}${DEMO_SUFFIX}` : base;
    return () => {
      document.title = base;
    };
  }, [connection.mode]);
  return (
    <AppLocalization><ThemeProvider>
      <ClientProvider value={value}>
        <QueryClientProvider client={queryClient}>
          <SlotsProvider registry={slots}>
            <UiSync />
            <AttentionTitle demo={connection.mode === "demo"} />
            <WorkspaceNavigationProvider home={home}><AutomationProvider><NewSessionWarmup /><Shell routes={routeList} home={home} /></AutomationProvider></WorkspaceNavigationProvider>
          </SlotsProvider>
        </QueryClientProvider>
      </ClientProvider>
    </ThemeProvider></AppLocalization>
  );
}
