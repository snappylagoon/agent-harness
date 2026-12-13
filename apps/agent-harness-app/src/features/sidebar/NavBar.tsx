import { useLocalization } from "@agent-harness/i18n/react";
import { EllipsisIcon } from "lucide-react";
import { Fragment } from "react";

import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { matchRoute, navigate, useHashPath } from "../../router/Router";
import type { NavPlace, RouteDef } from "../../router/Router";
import { NavItems, useNavGroups, useReplacedNavIds } from "../../slots/NavPlacement";
import type { UiSlot } from "../../slots/Slots";
import type { Contribution } from "../../slots/Slots";
import { ThemeToggle } from "../theme/ThemeToggle";
import { NavItemLink } from "./NavItemLink";
import { Tip, TooltipGroup } from "./Tip";

// The sidebar's bottom row, one line: `Options` at the start, `Usage, Theme` at the end. What each is comes from the route table's
// `nav` entries (`place`: "start" is the default, "end", or "options" for an item of the Options menu), in `nav.order`; no path is written here.
// A plugin's `app.nav.item` entries (the manifest) follow the start group. The open screen's button has `aria-current="page"`.

const entriesOf = (routes: readonly RouteDef[], place: NavPlace): RouteDef[] =>
  routes.filter((route) => route.nav !== undefined && route.nav.sidebar !== false && (route.nav.place ?? "start") === place).sort((a, b) => a.nav!.order - b.nav!.order);

function RouteButton({ route, active, index, count }: { route: RouteDef; active: boolean; index: number; count: number }) {
  const nav = route.nav!;
  const Icon = nav.icon;
  return (
    <NavItemLink label={nav.label} icon={Icon === undefined ? null : <Icon className="size-4" />} position={{ index, count }} active={active} to={route.path} badge={nav.Badge === undefined ? undefined : <nav.Badge />} />
  );
}

/** The Options icon button and its menu: one item per route placed in "options", with the route's icon, label and path. */
function OptionsMenu({ items, active, plugin }: { items: readonly RouteDef[]; active: string | null; plugin: readonly Contribution<typeof UiSlot.AppNavItem>[] }) {
  const { engine } = useLocalization();
  if (items.length === 0 && plugin.length === 0) {
    return null;
  }
  return (
    <DropdownMenu>
      <Tip label={engine.t("app.sidebar.options")} side="top" align="start">
        <DropdownMenuTrigger
          aria-label={engine.t("app.sidebar.options")}
          className="inline-flex size-(--chrome-control-height) shrink-0 items-center justify-center rounded-lg text-muted-foreground outline-none hover:bg-sidebar-accent hover:text-foreground focus-visible:ring-3 focus-visible:ring-sidebar-ring/50 aria-expanded:bg-sidebar-accent aria-expanded:text-foreground"
        >
          <EllipsisIcon className="size-4" aria-hidden="true" />
        </DropdownMenuTrigger>
      </Tip>
      <DropdownMenuContent side="top" align="start" className="w-44">
        {items.map((route) => {
          const Icon = route.nav!.icon;
          return (
            <DropdownMenuItem key={route.id} aria-current={active === route.id ? "page" : undefined} onClick={() => navigate(route.path)}>
              {Icon === undefined ? null : <Icon aria-hidden="true" />}
              {route.nav!.label}
            </DropdownMenuItem>
          );
        })}
        {plugin.map((entry) => (
          <Fragment key={entry.id}>{entry.menu?.()}</Fragment>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

export function NavBar({ routes }: { routes: readonly RouteDef[] }) {
  const { engine } = useLocalization();
  const path = useHashPath();
  const match = matchRoute(routes, path);
  const activeRoute = match?.route.parent ?? match?.route.id ?? null;
  const ctx = { activeRoute, route: match?.route.id ?? null };
  // a plugin entry may take a built-in button out (`hidden` + `replaces`) and joins a group with `place` (slots/NavPlacement.tsx)
  const replaced = useReplacedNavIds(ctx);
  const groups = useNavGroups(ctx);
  const shown = (place: NavPlace): RouteDef[] => entriesOf(routes, place).filter((route) => !replaced.has(`app/${route.id}`));
  const start = shown("start").filter((route) => route.id !== "settings");
  const end = shown("end");
  const options = shown("options");
  const count = start.length + groups.start.length + 1 + groups.after.length + groups.end.length + end.length + 1;
  return (
    <TooltipGroup>
      <nav aria-label={engine.t("app.sidebar.main")} className="flex min-w-max flex-1 items-center gap-1">
        {start.map((route, index) => (
          <RouteButton key={route.id} route={route} active={activeRoute === route.id} index={index} count={count} />
        ))}
        <NavItems items={groups.start} ctx={ctx} from={start.length} count={count} />
        <OptionsMenu items={options} active={activeRoute} plugin={groups.options} />
        <NavItems items={groups.after} ctx={ctx} from={start.length + groups.start.length + 1} count={count} />
        <span className="flex-1" aria-hidden="true" />
        <NavItems items={groups.end} ctx={ctx} from={start.length + groups.start.length + 1 + groups.after.length} count={count} />
        {end.map((route, index) => (
          <RouteButton key={route.id} route={route} active={activeRoute === route.id} index={start.length + groups.start.length + 1 + groups.after.length + groups.end.length + index} count={count} />
        ))}
        <ThemeToggle side="top" align="end" />
      </nav>
    </TooltipGroup>
  );
}
