import { lazy } from "react";
import type { RouteDef } from "../../router/Router";
import { SESSIONS_ALL_ROUTE, SESSIONS_ROUTE } from "./paths";

// Loaded when the route is first opened (the shell shows a skeleton meanwhile): the main bundle holds no screen.
const NewSessionScreen = lazy(() => import("./NewSessionScreen").then((module) => ({ default: module.NewSessionScreen })));
const SessionsScreen = lazy(() => import("./SessionsScreen").then((module) => ({ default: module.SessionsScreen })));

/** The new-session landing. The sidebar's session list is its sessions entry (the new-session button opens this), so the route is in the palette only. */
export const sessionsRoute: RouteDef = {
  id: "sessions",
  path: SESSIONS_ROUTE,
  title: "Sessions",
  element: () => <NewSessionScreen />,
  nav: { label: "Sessions", order: 10, sidebar: false },
  fullBleed: true,
};

/** The full list: no entry of its own, the "Sessions" entry stays highlighted. */
export const sessionsAllRoute: RouteDef = {
  id: "sessions-all",
  path: SESSIONS_ALL_ROUTE,
  title: "All sessions",
  parent: "sessions",
  element: () => <SessionsScreen />,
};
