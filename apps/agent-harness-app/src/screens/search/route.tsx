import { TextSearchIcon } from "lucide-react";
import { lazy } from "react";
import type { RouteDef } from "../../router/Router";

// Loaded when the route is first opened (the shell shows a skeleton meanwhile): the main bundle holds no screen.
const SearchScreen = lazy(() => import("./SearchScreen").then((module) => ({ default: module.SearchScreen })));

export const searchRoute: RouteDef = {
  id: "search",
  path: "/search",
  title: "Search",
  element: () => <SearchScreen />,
  nav: { label: "Search", icon: TextSearchIcon, order: 50, place: "options" },
};
