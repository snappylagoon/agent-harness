import { useLocalization } from "@agent-harness/i18n/react";
import { SettingsIcon } from "lucide-react";
import { Fragment } from "react";
import type { ReactElement } from "react";

import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { matchRoute, navigate, useHashPath } from "../../router/Router";
import type { NavPlace, RouteDef } from "../../router/Router";
import { useNavGroups, useReplacedNavIds } from "../../slots/NavPlacement";
import { SlotEntry } from "../../slots/Slot";
import type { Contribution, NavSlotContext, UiSlot } from "../../slots/Slots";
import { ThemeMenuItem } from "../theme/ThemeToggle";
import { Tip } from "./Tip";

const entriesOf = (routes: readonly RouteDef[], place: NavPlace): RouteDef[] =>
  routes.filter((route) => route.nav !== undefined && route.nav.sidebar !== false && (route.nav.place ?? "start") === place).sort((a, b) => a.nav!.order - b.nav!.order);

function PluginMenuItems({ items, ctx }: { items: readonly Contribution<typeof UiSlot.AppNavItem>[]; ctx: NavSlotContext }) {
  return items.map((entry, index) => <Fragment key={entry.id}>{entry.menu?.() ?? <SlotEntry entry={entry} ctx={ctx} position={{ index, count: items.length }} />}</Fragment>);
}

export function SidebarSettingsMenu({ routes, expanded, className, children, onNavigate }: {
  routes: readonly RouteDef[];
  expanded: boolean;
  className: string;
  children: ReactElement;
  onNavigate: () => void;
}) {
  const { engine } = useLocalization();
  const path = useHashPath();
  const match = matchRoute(routes, path);
  const activeRoute = match?.route.parent ?? match?.route.id ?? null;
  const ctx = { activeRoute, route: match?.route.id ?? null };
  const replaced = useReplacedNavIds(ctx);
  const groups = useNavGroups(ctx);
  const shown = (place: NavPlace): RouteDef[] => entriesOf(routes, place).filter((route) => !replaced.has(`app/${route.id}`));
  const settings = routes.find((route) => route.id === "settings" && !replaced.has(`app/${route.id}`));
  const renderRoutes = (items: readonly RouteDef[]) => items.map((route) => {
    const Icon = route.nav?.icon ?? (route.id === "settings" ? SettingsIcon : undefined);
    return <DropdownMenuItem key={route.id} aria-current={activeRoute === route.id ? "page" : undefined} onClick={() => { navigate(route.path); onNavigate(); }}>
      {Icon === undefined ? null : <Icon aria-hidden="true" />}
      <span className="min-w-0 flex-1 truncate">{route.nav?.label ?? route.title}</span>
      {route.nav?.Badge === undefined ? null : <route.nav.Badge />}
    </DropdownMenuItem>;
  });
  const trigger = <DropdownMenuTrigger aria-label={engine.t("app.shell.settings")} aria-current={activeRoute === "settings" ? "page" : undefined} className={className}>{children}</DropdownMenuTrigger>;
  return <DropdownMenu>
    {expanded ? trigger : <Tip label={engine.t("app.shell.settings")} side="right">{trigger}</Tip>}
    <DropdownMenuContent side="right" align="end" className="w-56" aria-label={engine.t("app.sidebar.main")}>
      {renderRoutes(settings === undefined ? [] : [settings])}
      <DropdownMenuSeparator />
      {renderRoutes(shown("start").filter((route) => route.id !== "settings"))}
      <PluginMenuItems items={groups.start} ctx={ctx} />
      {renderRoutes(shown("options"))}
      <PluginMenuItems items={groups.options} ctx={ctx} />
      <PluginMenuItems items={groups.after} ctx={ctx} />
      <PluginMenuItems items={groups.end} ctx={ctx} />
      {renderRoutes(shown("end"))}
      <DropdownMenuSeparator />
      <ThemeMenuItem />
    </DropdownMenuContent>
  </DropdownMenu>;
}
