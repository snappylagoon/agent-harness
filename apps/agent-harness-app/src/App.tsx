import { QueryClientProvider } from "@tanstack/react-query";
import { useEffect, useMemo, useRef } from "react";

import { ClientProvider } from "./client/ClientProvider";
import { createQueryClient } from "./client/Query";
import type { Connection } from "./connection/Connect";
import { useAttentionTitle } from "./features/attention/useWindowTitle";
import { ThemeProvider } from "./features/theme/ThemeProvider";
import { startPath } from "./features/layout/LastPlace";
import { flagValue } from "./features/settings/Flags";
import { Shell } from "./layout/Shell";
import { HOME_PATH, routes } from "./routes";
import type { RouteDef } from "./router/Router";
import { createRouteRegistry, useRouteList } from "./router/Routes";
import { registerBuiltins } from "./slots/Builtins";
import { SlotsProvider } from "./slots/Slot";
import { UiSync } from "./slots/Sync";
import { createSlotRegistry } from "./slots/Slots";

// The providers, in the order every screen relies on: the theme, the client (who to talk to), the query cache, then the shell and the route table.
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
  const start = useMemo(() => (home === HOME_PATH ? startPath(home, flagValue("dockEnabled")) : home), [home]);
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
    <ThemeProvider>
      <ClientProvider value={value}>
        <QueryClientProvider client={queryClient}>
          <SlotsProvider registry={slots}>
            <UiSync />
            <AttentionTitle demo={connection.mode === "demo"} />
            <Shell routes={routeList} home={start} />
          </SlotsProvider>
        </QueryClientProvider>
      </ClientProvider>
    </ThemeProvider>
  );
}
