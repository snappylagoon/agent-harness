import type { ReactNode } from "react";
import { ScrollArea } from "@/components/ui/scroll-area";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";

import { ProblemAlert } from "@/components/ProblemAlert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Empty, EmptyDescription, EmptyHeader, EmptyTitle } from "@/components/ui/empty";
import { Switch } from "@/components/ui/switch";
import { useClient } from "../../client/ClientProvider";
import { keys } from "../../client/Query";
import { messageOf } from "../../lib/Errors";
import { navigate } from "../../router/Router";
import { CollectionToolbar, FilterGroup } from "./CollectionToolbar";
import { CommunityGate, FlowKind, GATE_REASON } from "./CommunityBrowse";
import { BrowseView, FlowDialog, GatePanel, UrlDialog, useCommunityFlow, useCommunityGate, useCommunityRefresh } from "./CommunityBrowseView";
import type { RemovedCard } from "./CommunityBrowseView";
import { SettingsGroup, SettingsRow } from "./Group";
import { HistoryDialog } from "./HistoryDialog";
import { capabilityStateWords, capabilityWords, communityViews } from "./PluginManager";
import type { CommunityPlugin, PluginCapabilityRow, PluginTrust } from "./PluginManager";
import { rowActivates } from "./RowActivation";
import { settingsAddress } from "./SettingsNav";

// The Community plugins settings page (docs/specs/2026-12-18-core-community-plugins-plan.md, 5.4): the plugins that do not ship with the host. Two
// views: Installed (from a marketplace), Yours (made by you or by an agent) and Browse (the catalogue, with install, behind the community gate). A card has the trust, the version,
// what the plugin asks for in plain words with Approve, Deny and Revoke for each, the switch, and Remove with Undo.

const CommunityView = { Installed: "installed", Yours: "yours", Browse: "browse" } as const;
type CommunityView = (typeof CommunityView)[keyof typeof CommunityView];

const VIEWS: readonly { readonly value: CommunityView; readonly label: string }[] = [
  { value: CommunityView.Installed, label: "Installed" },
  { value: CommunityView.Yours, label: "Yours" },
  { value: CommunityView.Browse, label: "Browse" },
];

/** What each trust tier says in plain words. A community plugin is never `bundled`. */
export const TRUST_WORDS: Readonly<Record<PluginTrust, string>> = {
  bundled: "Ships with the app",
  marketplace: "From a marketplace",
  user: "Added by you",
  self_edited: "Changed by an agent",
};

/** What the manager keeps to tell the person what just happened: a removed plugin can be put back at once. */
type Removed = ({ readonly kind: "ui"; readonly version: number } | ({ readonly kind: "catalogue" } & Pick<RemovedCard, "version">)) & { readonly id: string; readonly name: string };

const statusVariant = (status: string): "secondary" | "destructive" | "outline" => (status === "failed" ? "destructive" : status === "active" || status === "mounted" ? "secondary" : "outline");

/** A plugin with a row in `ui.plugins.list`: its switch, its removal and its history go through the UI plugin calls. */
const isUiPlugin = (plugin: CommunityPlugin): boolean => plugin.origin !== null;

function Capability({ plugin, row }: { plugin: CommunityPlugin; row: PluginCapabilityRow }) {
  const client = useClient();
  const queries = useQueryClient();
  const params = { id: plugin.id, capability: row.capability };
  const answer = useMutation({
    mutationFn: (action: "approve" | "deny" | "revoke") => client.plugins.grants[action](params),
    onSettled: () => queries.invalidateQueries({ queryKey: keys.commands.plugins }),
  });
  const waiting = row.state === "requested";
  const granted = row.state === "granted";
  return (
    <li data-capability={row.capability} data-state={row.state} className="flex flex-wrap items-center gap-2 text-sm">
      <span>{capabilityWords(row.capability)}</span>
      <Badge variant={granted ? "secondary" : "outline"}>{capabilityStateWords(row.state)}</Badge>
      {waiting ? (
        <>
          <Button type="button" size="sm" variant="outline" disabled={answer.isPending} aria-label={`Approve ${row.capability}`} onClick={() => answer.mutate("approve")}>
            Approve
          </Button>
          <Button type="button" size="sm" variant="ghost" disabled={answer.isPending} aria-label={`Deny ${row.capability}`} onClick={() => answer.mutate("deny")}>
            Deny
          </Button>
        </>
      ) : null}
      {granted ? (
        <Button type="button" size="sm" variant="ghost" disabled={answer.isPending} aria-label={`Revoke ${row.capability}`} onClick={() => answer.mutate("revoke")}>
          Revoke
        </Button>
      ) : null}
      {row.needsSecond ? <span className="text-muted-foreground">One more approval is needed.</span> : null}
      {row.enforced ? null : <span className="text-muted-foreground">The host does not check this permission yet, so an answer changes nothing.</span>}
      {answer.isError ? <span className="text-destructive">{messageOf(answer.error)}</span> : null}
    </li>
  );
}

function CommunityRow({ plugin, settingsTab, onShow, onHistory, onRemove }: { plugin: CommunityPlugin; settingsTab: string | undefined; onShow: (id: string) => void; onHistory: () => void; onRemove: () => void }) {
  const client = useClient();
  const queries = useQueryClient();
  const [asking, setAsking] = useState(false);
  const ui = isUiPlugin(plugin);
  const change = useMutation({
    // the answer is the note the host gives when the change is not applied at once (a UI plugin only)
    mutationFn: async (): Promise<string | null> => {
      if (!ui) {
        await client.plugins.setEnabled({ id: plugin.id, enabled: !plugin.enabled });
        return null;
      }
      const result = await client.ui.plugins.setStatus({ id: plugin.id, status: plugin.enabled ? "disabled" : "active" });
      return result.application === "applied" ? null : (result.nextStep ?? result.application);
    },
    onSettled: () => Promise.all([queries.invalidateQueries({ queryKey: keys.ui.all }), queries.invalidateQueries({ queryKey: keys.commands.plugins })]),
  });
  const note = change.data ?? null;
  return (
    <div data-slot="extension-row" className="cursor-pointer hover:bg-muted/50" onClick={(event) => (rowActivates(event) ? onShow(plugin.id) : undefined)}>
      <SettingsRow
        label={
          <span className="flex flex-wrap items-center gap-2" data-community-plugin={plugin.id} data-ui-plugin={ui ? plugin.id : undefined} data-status={plugin.status} data-trust={plugin.trust}>
            {plugin.title}
            <Badge variant="outline">{TRUST_WORDS[plugin.trust]}</Badge>
            {plugin.experimental ? <Badge variant="outline">Experimental</Badge> : null}
            {plugin.version === null ? null : <span className="text-xs text-muted-foreground">v{plugin.version}</span>}
            <Badge variant={statusVariant(plugin.status)}>{plugin.status}</Badge>
          </span>
        }
        description={
          <>
            {plugin.description === "" ? null : <span className="block">{plugin.description}</span>}
            <span className="block">
              {plugin.author === null ? null : <>By {plugin.author}. </>}
              {plugin.repo === null ? null : (
                <a href={plugin.repo} target="_blank" rel="noreferrer" className="underline">
                  Source
                </a>
              )}
            </span>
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
          <>
            {plugin.capabilities.length === 0 ? null : (
              <div className="flex flex-col gap-1">
                <span className="text-xs font-medium text-muted-foreground">What it asks for</span>
                <ul aria-label={`What ${plugin.title} asks for`} className="flex flex-col gap-1">
                  {plugin.capabilities.map((row) => (
                    <Capability key={row.capability} plugin={plugin} row={row} />
                  ))}
                </ul>
              </div>
            )}
            {asking ? (
              <div role="group" aria-label={`Remove ${plugin.title}?`} className="flex flex-wrap items-center gap-2 text-sm">
                <span>Its folder is deleted and it disappears from the app. Its history is kept, so you can undo this right after or ask the agent to restore it later.</span>
                <Button type="button" size="sm" variant="destructive" onClick={onRemove}>
                  Confirm remove
                </Button>
                <Button type="button" size="sm" variant="outline" onClick={() => setAsking(false)}>
                  Keep it
                </Button>
              </div>
            ) : null}
          </>
        }
      >
        <div className="flex items-center gap-2">
          <Switch aria-label={`Enable ${plugin.title}`} checked={plugin.enabled} disabled={change.isPending} onCheckedChange={() => change.mutate()} />
          <Button type="button" size="sm" variant="ghost" aria-label={`Details of ${plugin.title}`} onClick={() => onShow(plugin.id)}>
            Details
          </Button>
          {settingsTab === undefined ? null : (
            <Button type="button" size="sm" variant="ghost" aria-label={`Settings of ${plugin.title}`} onClick={() => navigate(settingsAddress(settingsTab))}>
              Settings
            </Button>
          )}
          {ui ? (
            <Button type="button" size="sm" variant="outline" onClick={onHistory}>
              Restore
            </Button>
          ) : null}
          {ui && !asking ? (
            <Button type="button" size="sm" variant="ghost" aria-label={`Remove ${plugin.title}`} onClick={() => setAsking(true)}>
              Remove
            </Button>
          ) : null}
        </div>
      </SettingsRow>
    </div>
  );
}

export function CommunityPluginsPane({ plugins, settingsTabs, onShow, children }: { children?: ReactNode; plugins: readonly CommunityPlugin[]; settingsTabs: ReadonlyMap<string, string>; onShow: (id: string) => void }) {
  const client = useClient();
  const queries = useQueryClient();
  const [search, setSearch] = useState("");
  const [view, setView] = useState<CommunityView>(CommunityView.Installed);
  const [history, setHistory] = useState<string | null>(null);
  const [removed, setRemoved] = useState<Removed | null>(null);
  const invalidate = () => queries.invalidateQueries({ queryKey: keys.ui.all });
  const refresh = useCommunityRefresh();
  const gate = useCommunityGate();
  const flow = useCommunityFlow();
  // the first step of Add from GitHub URL (the address) is open
  const [adding, setAdding] = useState<boolean>(false);
  const allowed = gate.gate === CommunityGate.Allowed;
  const remove = useMutation({
    mutationFn: (plugin: CommunityPlugin) => client.ui.plugins.remove({ id: plugin.id }),
    onSuccess: (result, plugin) => {
      if (result.application === "applied" && result.documentVersion !== undefined) {
        setRemoved({ kind: "ui", id: plugin.id, name: plugin.title, version: result.documentVersion });
      }
    },
    onSettled: invalidate,
  });
  const undo = useMutation({
    // a plugin of the catalogue comes back through an install of the version that was removed, which the person already trusted by removing it
    mutationFn: async (gone: Removed) => {
      if (gone.kind === "ui") {
        await client.ui.plugins.restore({ id: gone.id, version: gone.version });
      } else {
        await client.marketplace.community.install({ id: gone.id, ...(gone.version === null ? {} : { version: gone.version }), trusted: true });
      }
    },
    onSuccess: () => setRemoved(null),
    onSettled: () => Promise.all([invalidate(), refresh()]),
  });
  const views = communityViews(plugins, search);
  const shown = view === CommunityView.Installed ? views.installed : views.yours;
  const browsing = view === CommunityView.Browse;
  return (
    <div className="flex min-h-0 flex-1 flex-col" aria-label="Community plugins">
      <CollectionToolbar
        noun="community plugins"
        search={search}
        onSearch={setSearch}
        filters={<FilterGroup label="Community view" options={VIEWS} value={view} onChange={setView} />}
        {...(browsing ? { newLabel: "Add from GitHub URL", onNew: () => setAdding(true), newDisabled: !allowed, newHint: GATE_REASON } : {})}
      />
      <ScrollArea fade className="min-h-48 flex-1" viewportClassName="pr-3" viewportProps={{ "data-slot": "plugin-settings-scroll" }}>
      <div className="flex flex-col gap-6 pb-3">
      {gate.gate === null ? null : (
        <GatePanel
          gate={gate.gate}
          pending={gate.pending}
          onSet={(next) => {
            gate.set(next);
            if (next === CommunityGate.Allowed) {
              setView(CommunityView.Browse);
            }
          }}
        />
      )}
      {gate.error === null || gate.error === undefined ? null : <ProblemAlert message={messageOf(gate.error)} />}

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
      {browsing ? (
        <BrowseView search={search} gate={gate.gate ?? CommunityGate.Restricted} flow={flow} onRemoved={(card: RemovedCard) => setRemoved({ kind: "catalogue", ...card })} />
      ) : shown.length > 0 ? (
        <SettingsGroup label={view === CommunityView.Installed ? "Installed" : "Yours"}>
          {shown.map((plugin) => (
            <CommunityRow key={plugin.id} plugin={plugin} settingsTab={settingsTabs.get(plugin.id)} onShow={onShow} onHistory={() => setHistory(plugin.id)} onRemove={() => remove.mutate(plugin)} />
          ))}
        </SettingsGroup>
      ) : search.trim() !== "" ? (
        <p className="text-sm text-muted-foreground">No community plugin matches “{search.trim()}”.</p>
      ) : view === CommunityView.Installed ? (
        <Empty className="border" aria-label="No installed plugins">
          <EmptyHeader>
            <EmptyTitle>No installed plugins yet</EmptyTitle>
            <EmptyDescription>A plugin you install from a marketplace shows here. Open Browse to find one.</EmptyDescription>
          </EmptyHeader>
        </Empty>
      ) : (
        <Empty className="border" aria-label="No plugins of your own">
          <EmptyHeader>
            <EmptyTitle>No plugins of your own yet</EmptyTitle>
            <EmptyDescription>
              Ask the agent in a chat to make one, for example &ldquo;Make me a Pomodoro timer widget&rdquo; or &ldquo;Add a file explorer to the sidebar&rdquo;. It builds the plugin, lets you preview it and asks before it installs it.
            </EmptyDescription>
          </EmptyHeader>
        </Empty>
      )}
      {children}
      </div>
      </ScrollArea>
      {adding ? (
        <UrlDialog
          onContinue={(url) => {
            setAdding(false);
            flow.open({ kind: FlowKind.Url, url });
          }}
          onClose={() => setAdding(false)}
        />
      ) : null}
      <FlowDialog flow={flow} />
      {history === null ? null : <HistoryDialog kind="ui_plugin" documentKey={history} title={`History of ${history}`} invalidate={[keys.ui.all]} onRestored={() => void invalidate()} onClose={() => setHistory(null)} />}
    </div>
  );
}
