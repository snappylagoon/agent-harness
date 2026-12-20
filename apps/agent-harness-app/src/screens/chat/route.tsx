import type { RouteDef } from "../../router/Router";
import { SESSION_ROUTE } from "../sessions/paths";

export const chatRoute: RouteDef = {
  id: "chat",
  path: SESSION_ROUTE,
  title: "Chat",
  parent: "sessions",
  fullBleed: true,
  element: () => null,
};
