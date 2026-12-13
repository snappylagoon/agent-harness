import type { RouteDef } from "../../router/Router";
import { SESSION_ROUTE } from "../sessions/paths";

// Compatibility alias; the navigation owner resolves membership before selecting an outlet.
export const chatRoute: RouteDef = {
  id: "chat",
  path: SESSION_ROUTE,
  title: "Chat",
  parent: "sessions",
  fullBleed: true,
  element: () => null,
};
