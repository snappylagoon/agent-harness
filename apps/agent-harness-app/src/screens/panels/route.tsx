import { lazy } from "react";
import type { RouteDef } from "../../router/Router";
import { PANEL_ROUTE } from "./paths";

const PanelScreen = lazy(() => import("./PanelScreen").then((module) => ({ default: module.PanelScreen })));

export const panelsRoute: RouteDef = {
  id: "panels",
  path: PANEL_ROUTE,
  title: "Panel",
  element: ({ owner, id }) => <PanelScreen key={`${owner}/${id}`} panelId={`${owner ?? ""}/${id ?? ""}`} />,
};
