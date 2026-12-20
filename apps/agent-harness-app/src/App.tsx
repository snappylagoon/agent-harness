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


export const DEMO_SUFFIX = " (demo)";

function AttentionTitle({ demo }: { demo: boolean }) {
  const original = useRef(document.title.replace(DEMO_SUFFIX, ""));
  useAttentionTitle(demo ? `${original.current}${DEMO_SUFFIX}` : original.current);
  return null;
}

export function App({ connection, table = routes, home = HOME_PATH }: { connection: Connection; table?: readonly RouteDef[]; home?: string }) {
  const queryClient = useMemo(() => createQueryClient(), []);
  const routeRegistry = useMemo(() => createRouteRegistry(table), [table]);
  const routeList = useRouteList(routeRegistry);
  const slots = useMemo(() => {
    const registry = createSlotRegistry();
    registerBuiltins(registry);
    return registry;
  }, []);
  const value = useMemo(() => ({ client: connection.client, ai: connection.ai, mode: connection.mode, label: connection.label, swap: connection.swap }), [connection]);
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
