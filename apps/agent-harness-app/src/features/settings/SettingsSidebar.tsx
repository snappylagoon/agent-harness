import { useLocalization } from "@agent-harness/i18n/react";
import { useQuery } from "@tanstack/react-query";
import { ArrowLeftIcon } from "lucide-react";
import { useState } from "react";

import { SidebarContent, SidebarHeader, SidebarInput } from "@/components/ui/sidebar";

import { useClient } from "../../client/ClientProvider";
import { keys } from "../../client/Query";
import { hashParam } from "../../lib/Hash";
import { Link, navigate, placeBeforeOwnSidebar, useHashPath } from "../../router/Router";
import { BACK_PATH, EXTENSIONS_GROUP, matching, offered, selectedOption, settingsAddress } from "./SettingsNav";
import { useSettingsTabs } from "./SettingsTabs";

// The sidebar of the settings page (docs/specs/SETTINGS_PAGE_PLAN.md): Back on top (to the session that was open, else the sessions), then the options in their groups. The chosen option is the
// address, so this and the page agree without sharing state. The items are the tabs of a vertical tablist and the page is its panel.

const item = "app-tab";

/** The options of a group are one rounded card, so a person reads them as a unit; the group's title sits above the card, outside it. */
const GROUP_CARD = "flex flex-col gap-0.5 rounded-xl border border-sidebar-border bg-background/60 p-1";

/** Whether the caller is an operator: the same query as the page's, so it is asked once. */
export function useIsOperator(): boolean {
  const client = useClient();
  return useQuery({ queryKey: keys.config.doctor, queryFn: () => client.config.doctor({}), retry: false }).isSuccess;
}

export function SettingsSidebar() {
  const { engine } = useLocalization();
  useHashPath();
  const operator = useIsOperator();
  const { builtins, plugged } = useSettingsTabs();
  const current = selectedOption(hashParam("tab"), operator, plugged.map((one) => one.id), builtins);
  const [query, setQuery] = useState("");
  const groups = matching(offered(operator, builtins), query);
  const pluggedShown = plugged.filter((one) => matching([{ title: EXTENSIONS_GROUP, options: [{ id: one.id, label: one.label ?? one.id, about: "", group: EXTENSIONS_GROUP, operator: false }] }], query).length > 0);
  return (
    <>
      <SidebarHeader className="flex-row justify-start gap-2">
        <Link
          to={placeBeforeOwnSidebar() ?? BACK_PATH}
          aria-label={engine.t("app.settings.backSessions")}
          className="flex h-(--chrome-control-height) min-w-0 flex-1 items-center gap-1.5 rounded-lg px-2 text-sm text-muted-foreground outline-none hover:bg-sidebar-accent hover:text-foreground focus-visible:ring-3 focus-visible:ring-sidebar-ring/50"
        >
          <ArrowLeftIcon className="size-4" aria-hidden="true" />
          {engine.t("app.settings.back")}
        </Link>
      </SidebarHeader>
      <SidebarHeader className="justify-start pt-0">
        <SidebarInput type="search" value={query} onChange={(event) => setQuery(event.target.value)} placeholder={engine.t("app.settings.search")} aria-label={engine.t("app.settings.search")} />
      </SidebarHeader>
      <SidebarHeader className="justify-start">
        <h2 className="min-w-0 truncate px-2 text-sm font-semibold">{engine.t("app.settings.title")}</h2>
      </SidebarHeader>
      <SidebarContent className="gap-0 px-0.75 pb-2">
        <div role="tablist" aria-orientation="vertical" aria-label={engine.t("app.settings.title")} className="app-tabs">
          {groups.map((group) => (
            <div key={group.title} role="presentation" className="flex flex-col gap-1.5">
              <p className="px-2.5 text-xs font-medium text-muted-foreground" aria-hidden="true">{group.title}</p>
              <div role="presentation" className={GROUP_CARD}>
              {group.options.map((option) => (
                <button key={option.id} type="button" role="tab" id={`settings-tab-${option.id}`} aria-selected={current === option.id} aria-controls="settings-panel" className={item} onClick={() => navigate(settingsAddress(option.id))}>
                  {option.label}
                </button>
              ))}
              </div>
            </div>
          ))}
          {groups.length === 0 && pluggedShown.length === 0 ? <p role="status" className="px-2.5 py-2 text-sm text-muted-foreground">{engine.t("app.settings.noMatch", { query })}</p> : null}
          {pluggedShown.length === 0 ? null : (
            <div role="presentation" className="flex flex-col gap-1.5">
              <p className="px-2.5 text-xs font-medium text-muted-foreground" aria-hidden="true">{EXTENSIONS_GROUP}</p>
              <div role="presentation" className={GROUP_CARD}>
              {pluggedShown.map((one) => (
                <button key={one.id} type="button" role="tab" id={`settings-tab-${one.id}`} aria-selected={current === one.id} aria-controls="settings-panel" className={item} onClick={() => navigate(settingsAddress(one.id))}>
                  {one.label ?? one.id}
                </button>
              ))}
              </div>
            </div>
          )}
        </div>
      </SidebarContent>
    </>
  );
}

