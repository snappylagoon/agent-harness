import { BrainIcon } from "lucide-react";
import { lazy } from "react";
import type { RouteDef } from "../../router/Router";
import { hashParam } from "../../lib/Hash";
import { MEMORY_ROUTE } from "./paths";

// Loaded when the route is first opened (the shell shows a skeleton meanwhile): the main bundle holds no screen.
const MemoryScreen = lazy(() => import("./MemoryScreen").then((module) => ({ default: module.MemoryScreen })));

export const memoryRoute: RouteDef = {
  id: "memory",
  path: MEMORY_ROUTE,
  title: "Memory",
  element: () => <MemoryScreen key={hashParam("session") ?? ""} />,
  nav: { label: "Memory", icon: BrainIcon, order: 55, place: "options" },
};
