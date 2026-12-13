import { useQueryClient } from "@tanstack/react-query";
import { useState } from "react";

import { ProblemAlert } from "@/components/ProblemAlert";
import { Badge } from "@/components/ui/badge";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";

import { keys } from "../../client/Query";
import { messageOf } from "../../lib/Errors";
import { usePluginList } from "../chat/Menus";
import type { PluginItem } from "../chat/PickerEntries";
import { matchesSearch } from "./Collection";
import { CollectionToolbar, FilterGroup, useCollectionView } from "./CollectionToolbar";
import { ScrollPages } from "./ScrollPages";

// The Plugins tab of the settings screen: the catalogue of the plugins the host mounted and what each registers, read-only (plugins are chosen in the plugins
// file of the host), in the layout of the other collections. A failed plugin is shown in red.

/** How a plugin status looks: one row per wire value. */
const LOOK: Readonly<Record<PluginItem["status"], { readonly name: string; readonly badge: "destructive" | "secondary" | "outline" }>> = {
  mounted: { name: "font-medium", badge: "secondary" },
  failed: { name: "font-medium text-destructive", badge: "destructive" },
  disabled: { name: "font-medium", badge: "outline" },
  loading: { name: "font-medium", badge: "outline" },
};

type Status = "all" | PluginItem["status"];
const STATUS_FILTER: readonly { readonly value: Status; readonly label: string }[] = [
  { value: "all", label: "All" },
  { value: "mounted", label: "Mounted" },
  { value: "failed", label: "Failed" },
  { value: "disabled", label: "Disabled" },
];

const registers = (plugin: PluginItem): string => (plugin.registries.length === 0 ? "nothing" : plugin.registries.join(", "));

function PluginsTable({ plugins }: { plugins: readonly PluginItem[] }) {
  return (
    <Table aria-label="Plugins list">
      <TableHeader>
        <TableRow>
          <TableHead>Plugin</TableHead>
          <TableHead>Status</TableHead>
          <TableHead>Registers</TableHead>
        </TableRow>
      </TableHeader>
      <TableBody>
        {plugins.map((plugin) => (
          <TableRow key={plugin.id} data-plugin={plugin.id} data-status={plugin.status}>
            <TableCell className="align-top whitespace-normal">
              <div className={LOOK[plugin.status].name}>{plugin.id}</div>
              <code className="font-mono text-xs text-muted-foreground">{plugin.module}</code>
            </TableCell>
            <TableCell className="align-top"><Badge variant={LOOK[plugin.status].badge}>{plugin.status}</Badge></TableCell>
            <TableCell className="align-top whitespace-normal text-muted-foreground">{registers(plugin)}</TableCell>
          </TableRow>
        ))}
      </TableBody>
    </Table>
  );
}

function PluginsGrid({ plugins }: { plugins: readonly PluginItem[] }) {
  return (
    <ul className="grid grid-cols-[repeat(auto-fill,minmax(16rem,1fr))] gap-3" aria-label="Plugins grid">
      {plugins.map((plugin) => (
        <li key={plugin.id} className="flex flex-col gap-2 rounded-md border p-3" data-plugin={plugin.id} data-status={plugin.status}>
          <div className="flex items-center justify-between gap-2">
            <span className={LOOK[plugin.status].name}>{plugin.id}</span>
            <Badge variant={LOOK[plugin.status].badge}>{plugin.status}</Badge>
          </div>
          <code className="font-mono text-xs break-all text-muted-foreground">{plugin.module}</code>
          <p className="text-sm text-muted-foreground">Registers: {registers(plugin)}</p>
        </li>
      ))}
    </ul>
  );
}

export function PluginsTab() {
  const queries = useQueryClient();
  const plugins = usePluginList(true);
  const [search, setSearch] = useState("");
  const [status, setStatus] = useState<Status>("all");
  const [view, setView] = useCollectionView("plugins");
  const all = plugins.data ?? [];
  const shown = all.filter((plugin) => (status === "all" || plugin.status === status) && matchesSearch(search, plugin.id, plugin.module, plugin.status, ...plugin.registries));
  return (
    <section aria-label="Plugin catalogue">
      <CollectionToolbar
        noun="plugins"
        search={search}
        onSearch={setSearch}
        view={view}
        onView={setView}
        onRefresh={() => void queries.invalidateQueries({ queryKey: keys.commands.plugins })}
        refreshing={plugins.isFetching}
        filters={<FilterGroup label="Status" options={STATUS_FILTER} value={status} onChange={setStatus} />}
      />
      {plugins.isError ? <ProblemAlert message={messageOf(plugins.error)} /> : null}
      {plugins.data === undefined ? null : all.length === 0 ? (
        <p className="text-sm text-muted-foreground">No plugin is mounted.</p>
      ) : shown.length === 0 ? (
        <p className="text-sm text-muted-foreground">No plugin matches.</p>
      ) : (
        <ScrollPages items={shown} resetKey={`${search}|${status}`}>
          {(visible) => (view === "list" ? <PluginsTable plugins={visible} /> : <PluginsGrid plugins={visible} />)}
        </ScrollPages>
      )}
    </section>
  );
}
