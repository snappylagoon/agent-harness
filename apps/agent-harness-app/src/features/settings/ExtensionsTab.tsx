import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";

import type { MethodResult } from "@agent-harness/client-sdk";

import { ProblemAlert } from "@/components/ProblemAlert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Empty, EmptyDescription, EmptyHeader, EmptyTitle } from "@/components/ui/empty";
import { Switch } from "@/components/ui/switch";
import { useClient } from "../../client/ClientProvider";
import { keys } from "../../client/Query";
import { messageOf } from "../../lib/Errors";
import { setPreview, useSession } from "../../slots/Session";
import { usePaneReplacements } from "../../slots/Entries";
import { fetchContributions } from "../../slots/Sync";
import { usePluginList } from "../chat/Menus";
import { SettingsCategory, SettingsGroup, SettingsRow } from "./Group";
import { rowActivates } from "./RowActivation";
import { DetailDialog } from "../inspect/DetailDialog";
import type { DetailField } from "../inspect/DetailDialog";
import { useDetail } from "../inspect/useDetail";
import { HistoryDialog } from "./HistoryDialog";
import { CollectionToolbar } from "./CollectionToolbar";
import { changeNote, filterPlugins, groupPlugins, isUserPluginOn, nativeHalfText } from "./PluginManager";
import type { SystemPlugin, UserPlugin } from "./PluginManager";

/** The extension whose detail is open: a plugin of the person, or a shipped one. */
type Shown = { readonly kind: "user" | "system"; readonly id: string };
type Show = (shown: Shown) => void;

/** A row of the list that opens its detail on a click anywhere on it except a control inside (`rowActivates`); the Details button is the keyboard way in. */
function Openable({ onActivate, children }: { onActivate: () => void; children: React.ReactNode }) {
  return (
    <div data-slot="extension-row" className="cursor-pointer hover:bg-muted/50" onClick={(event) => (rowActivates(event) ? onActivate() : undefined)}>
      {children}
    </div>
  );
}

// The Extensions tab of the settings screen (docs/specs/UI_PLUGINS_PLAN.md, 7.1): the UI plugins the host holds with their status and last error, the
// manifest files it refused, what this app could not show, and the controls: turn a plugin off or on, put an older version back, preview the plugins that
// are still being tried in this window.

type Plugin = UserPlugin;

const BADGE: Readonly<Record<Plugin["status"], "secondary" | "destructive" | "outline">> = { active: "secondary", preview: "outline", disabled: "outline", failed: "destructive" };

/** What the manager keeps to tell the person what just happened: a removed plugin can be put back at once. */
type Removed = { readonly id: string; readonly name: string; readonly version: number };

function PluginRow({ plugin, onShow, onHistory, onRemove }: { plugin: Plugin; onShow: Show; onHistory: () => void; onRemove: () => void }) {
  const client = useClient();
  const queries = useQueryClient();
  const on = isUserPluginOn(plugin);
  const [asking, setAsking] = useState(false);
  const change = useMutation({
    mutationFn: () => client.ui.plugins.setStatus({ id: plugin.id, status: on ? "disabled" : "active" }),
    onSettled: () => queries.invalidateQueries({ queryKey: keys.ui.all }),
  });
  const note = change.data !== undefined && change.data.application !== "applied" ? (change.data.nextStep ?? change.data.application) : null;
  return (
    <Openable onActivate={() => onShow({ kind: "user", id: plugin.id })}>
    <SettingsRow
      label={
        <span className="flex flex-wrap items-center gap-2" data-ui-plugin={plugin.id} data-status={plugin.status} data-origin={plugin.origin}>
          {plugin.name} <code className="text-xs text-muted-foreground">{plugin.id}</code> <span className="text-xs text-muted-foreground">v{plugin.version}</span>
          <Badge variant={BADGE[plugin.status]}>{plugin.status}</Badge>
        </span>
      }
      description={
        <>
          {plugin.entries.length === 0 ? "No entries." : `Entries: ${plugin.entries.map((entry) => entry.id).join(", ")}.`}
          {plugin.lastError === null ? null : <span className="block text-destructive">Last error: {plugin.lastError}</span>}
          {plugin.refusals.map((refusal) => (
            <span key={refusal.path} className="block text-destructive">
              {refusal.path}: {refusal.message}
            </span>
          ))}
          {note === null ? null : <span className="block">{note}</span>}
          {change.isError ? <span className="block text-destructive">{messageOf(change.error)}</span> : null}
        </>
      }
      below={
        asking ? (
          <div role="group" aria-label={`Remove ${plugin.name}?`} className="flex flex-wrap items-center gap-2 text-sm">
            <span>Its folder is deleted and it disappears from the app. Its history is kept, so you can undo this right after or ask the agent to restore it later.</span>
            <Button type="button" size="sm" variant="destructive" onClick={onRemove}>
              Confirm remove
            </Button>
            <Button type="button" size="sm" variant="outline" onClick={() => setAsking(false)}>
              Keep it
            </Button>
          </div>
        ) : null
      }
    >
      <div className="flex items-center gap-2">
        <Switch aria-label={`Enable ${plugin.name}`} checked={on} disabled={change.isPending} onCheckedChange={() => change.mutate()} />
        <Button type="button" size="sm" variant="ghost" aria-label={`Details of ${plugin.name}`} onClick={() => onShow({ kind: "user", id: plugin.id })}>
          Details
        </Button>
        <Button type="button" size="sm" variant="outline" onClick={onHistory}>
          Restore
        </Button>
        {asking ? null : (
          <Button type="button" size="sm" variant="ghost" aria-label={`Remove ${plugin.name}`} onClick={() => setAsking(true)}>
            Remove
          </Button>
        )}
      </div>
    </SettingsRow>
    </Openable>
  );
}

function SystemRow({ plugin, onShow }: { plugin: SystemPlugin; onShow: Show }) {
  const client = useClient();
  const queries = useQueryClient();
  const done = () => queries.invalidateQueries({ queryKey: keys.commands.plugins });
  const toggle = useMutation({ mutationFn: () => client.plugins.setEnabled({ id: plugin.id, enabled: !plugin.enabled }), onSettled: done });
  const reset = useMutation({ mutationFn: () => client.plugins.reset({ id: plugin.id }), onSettled: done });
  const changed = plugin.origin === "system_modified";
  const locked = plugin.enabled && !plugin.canDisable;
  const failure = toggle.error ?? reset.error;
  return (
    <Openable onActivate={() => onShow({ kind: "system", id: plugin.id })}>
    <SettingsRow
      label={
        <span className="flex flex-wrap items-center gap-2" data-system-plugin={plugin.id} data-origin={plugin.origin} data-status={plugin.status}>
          {plugin.id} <code className="text-xs text-muted-foreground">{plugin.module}</code>
          {changed ? <Badge variant="secondary">Modified</Badge> : null}
          {plugin.status === "failed" ? <Badge variant="destructive">failed</Badge> : null}
        </span>
      }
      description={
        <>
          {changed ? changeNote(plugin) : plugin.registries.length === 0 ? "Registers nothing." : `Registers: ${plugin.registries.join(", ")}.`}
          {locked ? <span className="block">It provides a service the host needs, so it stays on.</span> : null}
          {nativeHalfText(plugin) === null ? null : <span className="block" data-native-half={plugin.native?.available === true ? "ready" : "waiting"}>{nativeHalfText(plugin)}</span>}
          {failure === null ? null : <span className="block text-destructive">{messageOf(failure)}</span>}
        </>
      }
    >
      <div className="flex items-center gap-2">
        <Button type="button" size="sm" variant="ghost" aria-label={`Details of ${plugin.id}`} onClick={() => onShow({ kind: "system", id: plugin.id })}>
          Details
        </Button>
        <Switch aria-label={`Enable ${plugin.id}`} checked={plugin.enabled} disabled={locked || toggle.isPending} onCheckedChange={() => toggle.mutate()} />
        {changed ? (
          <Button type="button" size="sm" variant="outline" disabled={reset.isPending} onClick={() => reset.mutate()} aria-label={`Reset ${plugin.id} to default`}>
            Reset to default
          </Button>
        ) : null}
      </div>
    </SettingsRow>
    </Openable>
  );
}

export function ExtensionsTab() {
  const client = useClient();
  const queries = useQueryClient();
  const { preview, safe, needsNewer, skipped } = useSession();
  const [history, setHistory] = useState<string | null>(null);
  const [search, setSearch] = useState("");
  const detail = useDetail<Shown>();
  const [removed, setRemoved] = useState<Removed | null>(null);
  const remove = useMutation({
    mutationFn: (plugin: Plugin) => client.ui.plugins.remove({ id: plugin.id }),
    onSuccess: (result, plugin) => {
      if (result.application === "applied" && result.documentVersion !== undefined) {
        setRemoved({ id: plugin.id, name: plugin.name, version: result.documentVersion });
      }
    },
    onSettled: () => queries.invalidateQueries({ queryKey: keys.ui.all }),
  });
  const plugins = useQuery({ queryKey: keys.ui.plugins, queryFn: () => client.ui.plugins.list({}), retry: false });
  const system = usePluginList(true);
  const undo = useMutation({
    mutationFn: (gone: Removed) => client.ui.plugins.restore({ id: gone.id, version: gone.version }),
    onSuccess: () => setRemoved(null),
    onSettled: () => queries.invalidateQueries({ queryKey: keys.ui.all }),
  });
  const groups = groupPlugins(system.data ?? [], plugins.data?.items ?? []);
  const searching = search.trim() !== "";
  const found = filterPlugins(groups, search);
  const nothingFound = searching && plugins.data !== undefined && system.data !== undefined && found.yours.length + found.changed.length + found.builtin.length === 0;
  const shownUser = detail.shown?.kind === "user" ? (plugins.data?.items.find((one) => one.id === detail.shown?.id) ?? null) : null;
  const shownSystem = detail.shown?.kind === "system" ? ([...groups.changed, ...groups.builtin].find((one) => one.id === detail.shown?.id) ?? null) : null;
  const shownFields: { title: string; fields: DetailField[]; blocks?: { label: string; text: string }[] } | null =
    shownUser !== null
      ? {
          title: shownUser.name,
          fields: [
            { label: "Id", value: shownUser.id, mono: true, copy: true },
            { label: "Version", value: `v${shownUser.version}` },
            { label: "Origin", value: shownUser.origin },
            { label: "Status", value: shownUser.status },
            { label: "Enabled", value: isUserPluginOn(shownUser) ? "Yes" : "No" },
            { label: "Entries", value: shownUser.entries.map((entry) => entry.id).join(", ") || "None", mono: true, wide: true },
          ],
          blocks: [...(shownUser.lastError === null ? [] : [{ label: "Last error", text: shownUser.lastError }]), ...(shownUser.refusals.length === 0 ? [] : [{ label: "Refusals", text: shownUser.refusals.map((refusal) => `${refusal.path}: ${refusal.message}`).join("\n") }])],
        }
      : shownSystem !== null
        ? {
            title: shownSystem.id,
            fields: [
              { label: "Id", value: shownSystem.id, mono: true, copy: true },
              { label: "Module", value: shownSystem.module, mono: true },
              { label: "Origin", value: shownSystem.origin },
              { label: "Status", value: shownSystem.status },
              { label: "Enabled", value: shownSystem.enabled ? "Yes" : "No" },
              { label: "Registries", value: shownSystem.registries.join(", ") || "None", mono: true, wide: true },
            ],
          }
        : null;
  const served = useQuery({ queryKey: keys.ui.list(preview, safe), queryFn: () => fetchContributions(client, preview, safe), retry: false });
  const refusals = served.data?.refusals ?? [];
  const newer = Object.values(needsNewer).flat();
  const unshown = Object.values(skipped).flat();
  const paneNotes = usePaneReplacements().ignored;
  return (
    <div className="flex flex-col gap-6" aria-label="Extensions">
      <CollectionToolbar noun="extensions" search={search} onSearch={setSearch} />
      {nothingFound ? <p className="text-sm text-muted-foreground">No extension matches “{search.trim()}”.</p> : null}
      {searching ? null : <SettingsCategory title="This window" description="Applies to this window only; a new window starts without it.">
        <SettingsGroup>
          <SettingsRow label="Preview in this window" description="Also show the entries of plugins still in preview, here only.">
            <Switch aria-label="Preview in this window" checked={preview} onCheckedChange={setPreview} />
          </SettingsRow>
        </SettingsGroup>
      </SettingsCategory>}
      {removed === null ? null : (
        <div role="status" className="flex items-center justify-between gap-2 rounded-md border px-3 py-2 text-sm">
          <span>Removed {removed.name}.</span>
          <Button type="button" size="sm" variant="outline" disabled={undo.isPending} onClick={() => undo.mutate(removed)}>
            Undo
          </Button>
        </div>
      )}
      {remove.isError ? <ProblemAlert message={messageOf(remove.error)} /> : null}
      {undo.isError ? <ProblemAlert message={messageOf(undo.error)} /> : null}
      {searching && found.yours.length === 0 ? null : <SettingsCategory title="Yours" description="Plugins you made, or an agent made for you. You can turn them off, remove them and bring them back.">
        {plugins.isError ? <ProblemAlert message={messageOf(plugins.error)} /> : null}
        {plugins.data === undefined ? null : groups.yours.length === 0 ? (
          <Empty className="border" aria-label="No plugins of your own">
            <EmptyHeader>
              <EmptyTitle>No plugins of your own yet</EmptyTitle>
              <EmptyDescription>
                Ask the agent in a chat to make one, for example &ldquo;Make me a Pomodoro timer widget&rdquo; or &ldquo;Add a file explorer to the sidebar&rdquo;. It builds the plugin, lets you preview it and asks before it installs it.
              </EmptyDescription>
            </EmptyHeader>
          </Empty>
        ) : (
          <SettingsGroup label="Yours">
            {found.yours.map((plugin) => (
              <PluginRow key={plugin.id} plugin={plugin} onShow={detail.show} onHistory={() => setHistory(plugin.id)} onRemove={() => remove.mutate(plugin)} />
            ))}
          </SettingsGroup>
        )}
      </SettingsCategory>}
      {found.changed.length === 0 ? null : (
        <SettingsCategory title="Changed system plugins" description="Plugins that ship with the app and that you turned on or off. Reset puts one back as shipped.">
          <SettingsGroup label="Changed system plugins">
            {found.changed.map((plugin) => (
              <SystemRow key={plugin.id} plugin={plugin} onShow={detail.show} />
            ))}
          </SettingsGroup>
        </SettingsCategory>
      )}
      {searching && found.builtin.length === 0 ? null : <SettingsCategory title="Built-in" description="Plugins that ship with the app, as shipped.">
        {system.isError ? <ProblemAlert message={messageOf(system.error)} /> : null}
        {system.data === undefined ? null : (
          <SettingsGroup label="Built-in">
            {found.builtin.map((plugin) => (
              <SystemRow key={plugin.id} plugin={plugin} onShow={detail.show} />
            ))}
          </SettingsGroup>
        )}
      </SettingsCategory>}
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
      <DetailDialog
        open={shownFields !== null}
        onOpenChange={(open) => (open ? undefined : detail.hide())}
        title={shownFields?.title ?? ""}
        fields={shownFields?.fields ?? []}
        blocks={shownFields?.blocks}
      />
      {history === null ? null : <HistoryDialog kind="ui_plugin" documentKey={history} title={`History of ${history}`} invalidate={[keys.ui.all]} onRestored={() => void queries.invalidateQueries({ queryKey: keys.ui.all })} onClose={() => setHistory(null)} />}
    </div>
  );
}
