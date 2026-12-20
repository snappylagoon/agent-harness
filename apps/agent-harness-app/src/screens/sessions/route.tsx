import { lazy } from "react";
import type { RouteDef } from "../../router/Router";
import { SESSIONS_ALL_ROUTE, SESSIONS_ROUTE } from "./paths";

const NewSessionScreen = lazy(() => import("./NewSessionScreen").then((module) => ({ default: module.NewSessionScreen })));
const SessionsScreen = lazy(() => import("./SessionsScreen").then((module) => ({ default: module.SessionsScreen })));

export const sessionsRoute: RouteDef = {
  id: "sessions",
  path: SESSIONS_ROUTE,
  title: "Sessions",
  element: () => <NewSessionScreen />,
  nav: { label: "Sessions", order: 10, sidebar: false },
  fullBleed: true,
};

export const sessionsAllRoute: RouteDef = {
  id: "sessions-all",
  path: SESSIONS_ALL_ROUTE,
  title: "All sessions",
  parent: "sessions",
  element: () => <SessionsScreen />,
};
