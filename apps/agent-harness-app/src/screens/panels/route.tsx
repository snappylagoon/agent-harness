import { lazy } from "react";
import type { RouteDef } from "../../router/Router";
import { PANEL_ROUTE } from "./paths";

// Loaded when the route is first opened (the shell shows a skeleton meanwhile): the main bundle holds no screen.
const PanelScreen = lazy(() => import("./PanelScreen").then((module) => ({ default: module.PanelScreen })));

// No sidebar entry of its own: the panel's `app.nav.item` is the button that opens it.
export const panelsRoute: RouteDef = {
  id: "panels",
  path: PANEL_ROUTE,
  title: "Panel",
  element: ({ owner, id }) => <PanelScreen key={`${owner}/${id}`} panelId={`${owner ?? ""}/${id ?? ""}`} />,
};
