import { lazy } from "react";
import type { RouteDef } from "../../router/Router";
import { BOARD_ROUTE } from "./paths";

// Loaded when the route is first opened (the shell shows a skeleton meanwhile). No sidebar entry: the project selector's Tasks item opens it.
const BoardScreen = lazy(() => import("./BoardScreen").then((module) => ({ default: module.BoardScreen })));

export const boardRoute: RouteDef = {
  id: "board",
  path: BOARD_ROUTE,
  title: "Tasks",
  element: () => <BoardScreen />,
};
