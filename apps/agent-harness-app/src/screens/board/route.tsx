import type { RouteDef } from "../../router/Router";
import { BOARD_ROUTE } from "./paths";

// Compatibility alias; the navigation owner selects validated project Tasks or the project list.
export const boardRoute: RouteDef = {
  id: "board",
  path: BOARD_ROUTE,
  title: "Tasks",
  element: () => null,
};
