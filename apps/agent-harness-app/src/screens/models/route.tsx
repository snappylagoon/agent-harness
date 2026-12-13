import { ChartNoAxesColumnIcon } from "lucide-react";
import { lazy } from "react";
import type { RouteDef } from "../../router/Router";

// Loaded when the route is first opened (the shell shows a skeleton meanwhile): the main bundle holds no screen.
const ModelsScreen = lazy(() => import("./ModelsScreen").then((module) => ({ default: module.ModelsScreen })));

export const modelsRoute: RouteDef = {
  id: "models",
  path: "/models",
  title: "Models and usage",
  element: () => <ModelsScreen />,
  nav: { label: "Models and usage", icon: ChartNoAxesColumnIcon, order: 60, place: "end" },
};
