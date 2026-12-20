import type { RouteDef } from "../../router/Router";
import { BOARD_ROUTE } from "./paths";

export const boardRoute: RouteDef = {
  id: "board",
  path: BOARD_ROUTE,
  title: "Tasks",
  element: () => null,
};
