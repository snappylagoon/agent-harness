import { lazy } from "react";
import { flagValue } from "../../features/settings/Flags";
import type { RouteDef } from "../../router/Router";
import { SESSION_ROUTE } from "../sessions/paths";

// Loaded when the route is first opened (the shell shows a skeleton meanwhile): the main bundle holds no screen.
const ChatWorkspace = lazy(() => import("./ChatWorkspace").then((module) => ({ default: module.ChatWorkspace })));
const PaneHost = lazy(() => import("../../features/layout/PaneHost").then((module) => ({ default: module.PaneHost })));

// `/sessions/:id` is the chat; it has no sidebar entry of its own (the new-session landing and the session selector are the way in). With the dock on, the
// element is the dock with no key: a new address opens its session in a pane and never remounts the dock.
export const chatRoute: RouteDef = {
  id: "chat",
  path: SESSION_ROUTE,
  title: "Chat",
  parent: "sessions",
  fullBleed: true,
  element: ({ id }) => (flagValue("dockEnabled") ? <PaneHost sessionId={id ?? ""} /> : <ChatWorkspace key={id} sessionId={id ?? ""} />),
};
