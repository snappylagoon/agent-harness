import { useLocalization } from "@agent-harness/i18n/react";
import { useQuery } from "@tanstack/react-query";
import { ArrowLeftIcon } from "lucide-react";

import { SidebarContent, SidebarHeader } from "@/components/ui/sidebar";

import { useClient } from "../../client/ClientProvider";
import { keys } from "../../client/Query";
import { hashParam } from "../../lib/Hash";
import { Link, navigate, placeBeforeOwnSidebar, useHashPath } from "../../router/Router";
import { BACK_PATH, EXTENSIONS_GROUP, offered, selectedOption, settingsAddress } from "./SettingsNav";
import { useSettingsTabs } from "./SettingsTabs";

// The sidebar of the settings page (docs/specs/SETTINGS_PAGE_PLAN.md): Back on top (to the session that was open, else the sessions), then the options in their groups. The chosen option is the
// address, so this and the page agree without sharing state. The items are the tabs of a vertical tablist and the page is its panel.

const item = "app-tab";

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
  const groups = offered(operator, builtins);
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
      <SidebarHeader className="justify-start">
        <h2 className="min-w-0 truncate px-2 text-sm font-semibold">{engine.t("app.settings.title")}</h2>
      </SidebarHeader>
      <SidebarContent className="gap-0 px-2 pb-2">
        <div role="tablist" aria-orientation="vertical" aria-label={engine.t("app.settings.title")} className="app-tabs">
          {groups.map((group) => (
            <div key={group.title} role="presentation" className="flex flex-col gap-0.5">
              <p className="px-2.5 pb-1 text-xs font-medium text-muted-foreground" aria-hidden="true">{group.title}</p>
              {group.options.map((option) => (
                <button key={option.id} type="button" role="tab" id={`settings-tab-${option.id}`} aria-selected={current === option.id} aria-controls="settings-panel" className={item} onClick={() => navigate(settingsAddress(option.id))}>
                  {option.label}
                </button>
              ))}
            </div>
          ))}
          {plugged.length === 0 ? null : (
            <div role="presentation" className="flex flex-col gap-0.5">
              <p className="px-2.5 pb-1 text-xs font-medium text-muted-foreground" aria-hidden="true">{EXTENSIONS_GROUP}</p>
              {plugged.map((one) => (
                <button key={one.id} type="button" role="tab" id={`settings-tab-${one.id}`} aria-selected={current === one.id} aria-controls="settings-panel" className={item} onClick={() => navigate(settingsAddress(one.id))}>
                  {one.label ?? one.id}
                </button>
              ))}
            </div>
          )}
        </div>
      </SidebarContent>
    </>
  );
}

