import { useQuery } from "@tanstack/react-query";
import { useMemo, useState } from "react";

import { ProblemAlert } from "@/components/ProblemAlert";
import { Switch } from "@/components/ui/switch";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { useClient } from "../../client/ClientProvider";
import { keys } from "../../client/Query";
import { messageOf } from "../../lib/Errors";
import { usePaneReplacements } from "../../slots/Entries";
import { setPreview, useSession } from "../../slots/Session";
import { fetchContributions } from "../../slots/Sync";
import { usePluginList } from "../chat/Menus";
import { DetailDialog } from "../inspect/DetailDialog";
import type { DetailField } from "../inspect/DetailDialog";
import { useDetail } from "../inspect/useDetail";
import { CommunityPluginsPane, TRUST_WORDS } from "./CommunityPluginsPane";
import { CorePluginsPane } from "./CorePluginsPane";
import { SettingsCategory, SettingsGroup, SettingsRow } from "./Group";
import { capabilityStateWords, capabilityWords, mergePlugins } from "./PluginManager";
import type { ManagedPlugin } from "./PluginManager";
import { useSettingsTabs } from "./SettingsTabs";

// The Extensions tab of the settings screen (docs/specs/2026-12-18-core-community-plugins-plan.md, 5.4): two sub-tabs, Core plugins (they ship with the host) and
// Community plugins (they do not). Under them: the preview switch of this window, the manifest files the host refused, the pane replacements that lost, and
// what this app could not show. The two lists the host serves (`plugins.list` and `ui.plugins.list`) are merged once here.

const SubTab = { Core: "core", Community: "community" } as const;
type SubTab = (typeof SubTab)[keyof typeof SubTab];

/** The plugin whose detail is open. */
type Shown = { readonly kind: SubTab; readonly id: string };

const yesNo = (value: boolean): string => (value ? "Yes" : "No");

function detailOf(plugin: ManagedPlugin): { title: string; fields: DetailField[]; blocks?: { label: string; text: string }[] } {
  const common: DetailField[] = [
    { label: "Id", value: plugin.id, mono: true, copy: true },
    { label: "Category", value: plugin.category },
    { label: "Status", value: plugin.status },
    { label: "Enabled", value: yesNo(plugin.enabled) },
  ];
  if (plugin.kind === SubTab.Core) {
    return {
      title: plugin.title,
      fields: [
        ...common,
        { label: "Module", value: plugin.module, mono: true },
        { label: "Can be disabled", value: yesNo(plugin.canDisable) },
        { label: "Changed from default", value: yesNo(plugin.changed) },
        { label: "Registries", value: plugin.registries.join(", ") || "None", mono: true, wide: true },
        ...(plugin.data === undefined ? [] : [{ label: "Data", value: plugin.data.collections.map((collection) => collection.name).join(", ") || "None", mono: true, wide: true }]),
      ],
    };
  }
  const errors = [...(plugin.lastError === null ? [] : [{ label: "Last error", text: plugin.lastError }]), ...(plugin.refusals.length === 0 ? [] : [{ label: "Refusals", text: plugin.refusals.map((refusal) => `${refusal.path}: ${refusal.message}`).join("\n") }])];
  const asks = plugin.capabilities.length === 0 ? [] : [{ label: "What it asks for", text: plugin.capabilities.map((row) => `${capabilityWords(row.capability)} (${capabilityStateWords(row.state)})`).join("\n") }];
  return {
    title: plugin.title,
    fields: [
      ...common,
      { label: "Trust", value: TRUST_WORDS[plugin.trust] },
      { label: "Version", value: plugin.version === null ? "Unknown" : `v${plugin.version}` },
      { label: "Entries", value: plugin.entries.map((entry) => entry.id).join(", ") || "None", mono: true, wide: true },
    ],
    blocks: [...asks, ...errors],
  };
}

export function ExtensionsTab() {
  const client = useClient();
  const { preview, safe, needsNewer, skipped } = useSession();
  const [tab, setTab] = useState<SubTab>(SubTab.Core);
  const detail = useDetail<Shown>();
  const plugins = useQuery({ queryKey: keys.ui.plugins, queryFn: () => client.ui.plugins.list({}), retry: false });
  const system = usePluginList(true);
  const { plugged } = useSettingsTabs();
  // the Settings tab each plugin adds, by plugin id (the first one when it adds several): the gear of its row goes there
  const settingsTabs = useMemo(() => {
    const tabs = new Map<string, string>();
    for (const entry of plugged) {
      const owner = entry.id.split("/")[0] ?? "";
      if (owner !== "" && !tabs.has(owner)) {
        tabs.set(owner, entry.id);
      }
    }
    return tabs;
  }, [plugged]);
  const merged = useMemo(() => mergePlugins(system.data ?? [], plugins.data?.items ?? [], { settingsIds: new Set(settingsTabs.keys()) }), [system.data, plugins.data, settingsTabs]);
  const shown = detail.shown === null ? null : ((detail.shown.kind === SubTab.Core ? merged.core : merged.community).find((one) => one.id === detail.shown?.id) ?? null);
  const shownFields = shown === null ? null : detailOf(shown);
  const served = useQuery({ queryKey: keys.ui.list(preview, safe), queryFn: () => fetchContributions(client, preview, safe), retry: false });
  const refusals = served.data?.refusals ?? [];
  const newer = Object.values(needsNewer).flat();
  const unshown = Object.values(skipped).flat();
  const paneNotes = usePaneReplacements().ignored;
  return (
    <div className="flex flex-col gap-6" aria-label="Extensions">
      {system.isError ? <ProblemAlert message={messageOf(system.error)} /> : null}
      {plugins.isError ? <ProblemAlert message={messageOf(plugins.error)} /> : null}
      <Tabs value={tab} onValueChange={(next) => setTab(next as SubTab)}>
        <TabsList variant="line" aria-label="Kinds of plugins" className="group-data-horizontal/tabs:h-(--chrome-height) w-full max-w-full justify-start overflow-x-auto">
          <TabsTrigger value={SubTab.Core} className="h-(--chrome-control-height) flex-none">
            Core plugins
          </TabsTrigger>
          <TabsTrigger value={SubTab.Community} className="h-(--chrome-control-height) flex-none">
            Community plugins
          </TabsTrigger>
        </TabsList>
        <TabsContent value={SubTab.Core}>
          <CorePluginsPane plugins={merged.core} settingsTabs={settingsTabs} onShow={(id) => detail.show({ kind: SubTab.Core, id })} />
        </TabsContent>
        <TabsContent value={SubTab.Community}>
          <CommunityPluginsPane plugins={merged.community} settingsTabs={settingsTabs} onShow={(id) => detail.show({ kind: SubTab.Community, id })} />
        </TabsContent>
      </Tabs>
      <SettingsCategory title="This window" description="Applies to this window only; a new window starts without it.">
        <SettingsGroup>
          <SettingsRow label="Preview in this window" description="Also show the entries of plugins still in preview, here only.">
            <Switch aria-label="Preview in this window" checked={preview} onCheckedChange={setPreview} />
          </SettingsRow>
        </SettingsGroup>
      </SettingsCategory>
      {refusals.length === 0 ? null : (
        <SettingsCategory title="Refused files" description="The host kept the last good version of each, if it had one.">
          <ul aria-label="Refusals" className="flex flex-col gap-1 text-sm">
            {refusals.map((refusal) => (
              <li key={`${refusal.owner}|${refusal.path}`} data-refusal={refusal.plugin ?? refusal.owner}>
                <strong>{refusal.plugin ?? refusal.owner}</strong> <code className="text-xs">{refusal.path}</code>: {refusal.message}
              </li>
            ))}
          </ul>
        </SettingsCategory>
      )}
      {paneNotes.length === 0 ? null : (
        <SettingsCategory title="Pane replacements ignored" description="Only the first plugin that replaces a pane kind is used; the others are ignored.">
          <ul aria-label="Ignored pane replacements" className="flex flex-col gap-1 text-sm">
            {paneNotes.map(({ entry, kind, winner }) => (
              <li key={entry.id} data-pane-replace-ignored={entry.id}>
                <code className="text-xs">{entry.id}</code> also replaces the {kind} pane; <code className="text-xs">{winner.id}</code> is used instead
              </li>
            ))}
          </ul>
        </SettingsCategory>
      )}
      {newer.length === 0 && unshown.length === 0 ? null : (
        <SettingsCategory title="Not shown by this app" description="The host serves them, this app cannot show them.">
          <ul aria-label="Not shown" className="flex flex-col gap-1 text-sm">
            {newer.map((item) => (
              <li key={item.id}>
                <strong>{item.owner}</strong> <code className="text-xs">{item.id}</code>: needs a newer app (contract {item.contract})
              </li>
            ))}
            {unshown.map((item) => (
              <li key={item.id}>
                <strong>{item.owner}</strong> <code className="text-xs">{item.id}</code>: this app has no place for it
              </li>
            ))}
          </ul>
        </SettingsCategory>
      )}
      <DetailDialog open={shownFields !== null} onOpenChange={(open) => (open ? undefined : detail.hide())} title={shownFields?.title ?? ""} fields={shownFields?.fields ?? []} blocks={shownFields?.blocks} />
    </div>
  );
}
