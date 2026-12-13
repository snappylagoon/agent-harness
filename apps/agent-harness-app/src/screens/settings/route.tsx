import { SettingsIcon } from "lucide-react";
import { lazy } from "react";
import type { RouteDef } from "../../router/Router";
import { SettingsSidebar } from "../../features/settings/SettingsSidebar";

// Loaded when the route is first opened (the shell shows a skeleton meanwhile): the main bundle holds no screen.
const SettingsScreen = lazy(() => import("./SettingsScreen").then((module) => ({ default: module.SettingsScreen })));

export const settingsRoute: RouteDef = {
  id: "settings",
  path: "/settings",
  title: "Settings",
  element: () => <SettingsScreen />,
  // its own sidebar (Back to the sessions, then the options) and the whole area beside it (docs/specs/SETTINGS_PAGE_PLAN.md)
  sidebar: SettingsSidebar,
  fullBleed: true,
  nav: { label: "Settings", icon: SettingsIcon, order: 20 },
};
