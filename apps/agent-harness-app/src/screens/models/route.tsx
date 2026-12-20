import { ChartNoAxesColumnIcon } from "lucide-react";
import { lazy } from "react";
import type { RouteDef } from "../../router/Router";

const ModelsScreen = lazy(() => import("./ModelsScreen").then((module) => ({ default: module.ModelsScreen })));

export const modelsRoute: RouteDef = {
  id: "models",
  path: "/models",
  title: "Models and usage",
  element: () => <ModelsScreen />,
  nav: { label: "Models and usage", icon: ChartNoAxesColumnIcon, order: 60, place: "end" },
};
