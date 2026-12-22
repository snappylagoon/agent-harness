import { LabelTargetKind } from "@agent-harness/protocol/Labels";
import type { ReactNode } from "react";
import { ScrollArea } from "@/components/ui/scroll-area";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { LockIcon, SettingsIcon } from "lucide-react";
import { useState } from "react";

import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { DefaultMark } from "@/components/ui/default-mark";
import { Switch } from "@/components/ui/switch";
import { useClient } from "../../client/ClientProvider";
import { keys } from "../../client/Query";
import { messageOf } from "../../lib/Errors";
import { navigate } from "../../router/Router";
import { CollectionToolbar } from "./CollectionToolbar";
import { SettingsCategory, SettingsGroup, SettingsRow } from "./Group";
import { coreCategories, coreSwitch, isChanged, nativeHalfText } from "./PluginManager";
import type { CorePlugin } from "./PluginManager";
import { rowActivates } from "./RowActivation";
import { settingsAddress } from "./SettingsNav";
import { LabelFilter, LabelsProvider, TargetLabels, useLabels } from "../labels/Labels";


function CoreRow({ plugin, settingsTab, onShow }: { plugin: CorePlugin; settingsTab: string | undefined; onShow: (id: string) => void }) {
  const client = useClient();
  const queries = useQueryClient();
  const done = () => {
    void queries.invalidateQueries({ queryKey: keys.commands.plugins });
    void queries.invalidateQueries({ queryKey: keys.ui.all });
    void queries.invalidateQueries({ queryKey: keys.meta.info });
  };
  const toggle = useMutation({ mutationFn: () => client.plugins.setEnabled({ id: plugin.id, enabled: !plugin.enabled }), onSettled: done });
  const reset = useMutation({ mutationFn: () => client.plugins.reset({ id: plugin.id }), onSettled: done });
  const mode = coreSwitch(plugin);
  const changed = isChanged(plugin);
  const failure = toggle.error ?? reset.error;
  return (
    <div data-slot="extension-row" className="cursor-pointer hover:bg-muted/50" onClick={(event) => (rowActivates(event) ? onShow(plugin.id) : undefined)}>
      <SettingsRow
        label={
          <span className="flex flex-wrap items-center gap-2" data-core-plugin={plugin.id} data-status={plugin.status} data-changed={changed ? "true" : undefined}>
            {plugin.title}
            <TargetLabels catalogue targetId={plugin.id} name={plugin.title} />
            {plugin.experimental ? <Badge variant="outline">Experimental</Badge> : null}
            {plugin.status === "failed" ? <Badge variant="destructive">failed</Badge> : null}
            {changed ? <Badge variant="secondary">Changed from default</Badge> : null}
          </span>
        }
        description={
          <>
            {plugin.description === "" ? "No description." : plugin.description}
            {changed ? (
              <span className="mt-1 flex items-center gap-1">
                Default: {plugin.enabled ? "off" : "on"} <DefaultMark />
              </span>
            ) : null}
            {nativeHalfText(plugin) === null ? null : <span className="block" data-native-half={plugin.native?.available === true ? "ready" : "waiting"}>{nativeHalfText(plugin)}</span>}
            {mode === "locked" ? <span className="block">It provides a service the host needs, so it stays on.</span> : null}
            {failure === null ? null : <span className="block text-destructive">{messageOf(failure)}</span>}
          </>
        }
      >
        <div className="flex items-center gap-2">
          {changed ? (
            <Button type="button" size="sm" variant="outline" disabled={reset.isPending} aria-label={`Reset ${plugin.title} to default`} onClick={() => reset.mutate()}>
              Reset
            </Button>
          ) : null}
          {settingsTab === undefined ? null : (
            <Button type="button" size="icon" variant="ghost" className="size-(--chrome-control-height)" aria-label={`Settings of ${plugin.title}`} title={`Settings of ${plugin.title}`} onClick={() => navigate(settingsAddress(settingsTab))}>
              <SettingsIcon aria-hidden="true" />
            </Button>
          )}
          {mode === "locked" ? (
            <span role="img" aria-label={`${plugin.title} cannot be turned off`} title="It cannot be turned off" className="inline-flex size-(--chrome-control-height) items-center justify-center text-muted-foreground">
              <LockIcon className="size-4" aria-hidden="true" />
            </span>
          ) : (
            <Switch aria-label={`Enable ${plugin.title}`} checked={mode === "on"} disabled={toggle.isPending} onCheckedChange={() => toggle.mutate()} />
          )}
        </div>
      </SettingsRow>
    </div>
  );
}

export function CorePluginsPane({ plugins, settingsTabs, onShow, children }: { children?: ReactNode; plugins: readonly CorePlugin[]; settingsTabs: ReadonlyMap<string, string>; onShow: (id: string) => void }) {
  const labels = useLabels(LabelTargetKind.Plugin);
  const [search, setSearch] = useState("");
  const groups = coreCategories(plugins.filter((plugin) => labels.matches(plugin.id, search, plugin.title, plugin.id, plugin.description, plugin.category, plugin.module)), "");
  return (
    <LabelsProvider value={labels}><div className="flex min-h-0 flex-1 flex-col" aria-label="Core plugins">
      <CollectionToolbar filters={<LabelFilter />} filtersInline noun="core plugins" search={search} onSearch={setSearch} />
      <ScrollArea fade className="min-h-48 flex-1" viewportClassName="pr-3" viewportProps={{ "data-slot": "plugin-settings-scroll" }}>
      <div className="flex flex-col gap-6 pb-3">
      {plugins.length > 0 && groups.length === 0 ? <p className="text-sm text-muted-foreground">No core plugin matches “{search.trim()}”.</p> : null}
      {groups.map((group) => (
        <SettingsCategory key={group.category} title={group.label}>
          <SettingsGroup label={group.label}>
            {group.plugins.map((plugin) => (
              <CoreRow key={plugin.id} plugin={plugin} settingsTab={settingsTabs.get(plugin.id)} onShow={onShow} />
            ))}
          </SettingsGroup>
        </SettingsCategory>
      ))}
      {children}
      </div>
      </ScrollArea>
    </div></LabelsProvider>
  );
}
