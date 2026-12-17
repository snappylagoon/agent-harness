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
import { CollectionCard, CollectionGrid } from "./CollectionGrid";
import { DetailDialog } from "../inspect/DetailDialog";
import { useDetail } from "../inspect/useDetail";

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

type Show = (plugin: PluginItem) => void;

/** The data a plugin declared, as one nonwrapping line of chips: each collection (tier, scopes), then files and vectors. */
function DataChips({ plugin }: { plugin: PluginItem }) {
  const data = plugin.data;
  if (data === undefined) {
    return null;
  }
  return (
    <div className="flex min-w-0 flex-nowrap gap-1 overflow-x-auto" aria-label="Declared data">
      {data.collections.map((collection) => (
        <Badge key={collection.name} variant="outline" title={`${collection.tier}, scopes: ${collection.scopes.join(", ")}, api: ${collection.api}`}>
          {collection.name}
        </Badge>
      ))}
      {data.files ? <Badge variant="secondary">files</Badge> : null}
      {data.vectors ? <Badge variant="secondary">vectors</Badge> : null}
    </div>
  );
}

/** The id as the one tab stop of its row or card: Enter opens the detail, as a click on the rest of the row does. */
function IdButton({ plugin, onShow }: { plugin: PluginItem; onShow: Show }) {
  return (
    <button type="button" className={`text-left hover:underline focus-visible:underline focus-visible:outline-none ${LOOK[plugin.status].name}`} onClick={() => onShow(plugin)}>
      {plugin.id}
    </button>
  );
}

function PluginsTable({ plugins, onShow }: { plugins: readonly PluginItem[]; onShow: Show }) {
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
          <TableRow key={plugin.id} data-plugin={plugin.id} data-status={plugin.status} onActivate={() => onShow(plugin)}>
            <TableCell className="align-top whitespace-normal">
              <div><IdButton plugin={plugin} onShow={onShow} /></div>
              <code className="font-mono text-xs text-muted-foreground">{plugin.module}</code>
              <DataChips plugin={plugin} />
            </TableCell>
            <TableCell className="align-top"><Badge variant={LOOK[plugin.status].badge}>{plugin.status}</Badge></TableCell>
            <TableCell className="align-top whitespace-normal text-muted-foreground">{registers(plugin)}</TableCell>
          </TableRow>
        ))}
      </TableBody>
    </Table>
  );
}

function PluginsGrid({ plugins, onShow }: { plugins: readonly PluginItem[]; onShow: Show }) {
  return (
    <CollectionGrid minRem={16} aria-label="Plugins grid">
      {plugins.map((plugin) => (
        <CollectionCard key={plugin.id} data-plugin={plugin.id} data-status={plugin.status} onActivate={() => onShow(plugin)}>
          <div className="flex items-center justify-between gap-2">
            <IdButton plugin={plugin} onShow={onShow} />
            <Badge variant={LOOK[plugin.status].badge}>{plugin.status}</Badge>
          </div>
          <code className="font-mono text-xs break-all text-muted-foreground">{plugin.module}</code>
          <p className="text-sm text-muted-foreground">Registers: {registers(plugin)}</p>
          <DataChips plugin={plugin} />
        </CollectionCard>
      ))}
    </CollectionGrid>
  );
}

export function PluginsTab() {
  const queries = useQueryClient();
  const plugins = usePluginList(true);
  const [search, setSearch] = useState("");
  const [status, setStatus] = useState<Status>("all");
  const [view, setView] = useCollectionView("plugins");
  const detail = useDetail<PluginItem>();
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
          {(visible) => (view === "list" ? <PluginsTable plugins={visible} onShow={detail.show} /> : <PluginsGrid plugins={visible} onShow={detail.show} />)}
        </ScrollPages>
      )}
      <DetailDialog
        open={detail.shown !== null}
        onOpenChange={(open) => (open ? undefined : detail.hide())}
        title={detail.shown?.id ?? ""}
        badges={detail.shown === null ? undefined : <Badge variant={LOOK[detail.shown.status].badge}>{detail.shown.status}</Badge>}
        fields={detail.shown === null ? [] : [
          { label: "Id", value: detail.shown.id, mono: true, copy: true },
          { label: "Module", value: detail.shown.module, mono: true, copy: true, wide: true },
          { label: "Version", value: detail.shown.version ?? "–" },
          { label: "Status", value: detail.shown.status },
          { label: "Origin", value: detail.shown.origin },
          { label: "Enabled", value: detail.shown.enabled ? "Yes" : "No" },
          { label: "Can be disabled", value: detail.shown.canDisable ? "Yes" : "No (it provides a seam the host needs)" },
          { label: "Registers", value: registers(detail.shown), wide: true },
        ]}
      />
    </section>
  );
}
