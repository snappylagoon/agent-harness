import { SettingsIcon } from "lucide-react";
import { lazy } from "react";
import type { RouteDef } from "../../router/Router";
import { SettingsSidebar } from "../../features/settings/SettingsSidebar";

const SettingsScreen = lazy(() => import("./SettingsScreen").then((module) => ({ default: module.SettingsScreen })));

export const settingsRoute: RouteDef = {
  id: "settings",
  path: "/settings",
  title: "Settings",
  element: () => <SettingsScreen />,
  sidebar: SettingsSidebar,
  fullBleed: true,
  nav: { label: "Settings", icon: SettingsIcon, order: 20 },
};
