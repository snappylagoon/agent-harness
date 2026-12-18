import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useReducer, useRef, useState } from "react";

import { isAgentError } from "@agent-harness/client-sdk";
import { ProblemAlert } from "@/components/ProblemAlert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { DefaultMark } from "@/components/ui/default-mark";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Empty, EmptyDescription, EmptyHeader, EmptyTitle } from "@/components/ui/empty";
import { Input } from "@/components/ui/input";
import { useClient } from "../../client/ClientProvider";
import { keys } from "../../client/Query";
import { messageOf } from "../../lib/Errors";
import { SettingsGroup, SettingsRow } from "./Group";
import { CARD_STATE_WORDS, CardButton, CommunityGate, FlowKind, FlowPhase, IDLE_FLOW, ISOLATION_WORDS, browseEntries, cardActions, communityProblem, flowReducer, isIsolatedCapability, repoLink } from "./CommunityBrowse";
import type { Approval, CatalogueEntry, FlowState, FlowTarget } from "./CommunityBrowse";
import { capabilityWords } from "./PluginManager";

// Browse, the gate and the install dialog of the Community plugins sub-tab (docs/specs/2026-12-18-core-community-plugins-plan.md, 5.3 to 5.5). The states,
// the buttons and the dialog phases are in `CommunityBrowse.ts`; this file only shows them and makes the calls.

const problemOf = (error: unknown): string => communityProblem(isAgentError(error) ? error.code : undefined, messageOf(error));

/** Reads the catalogue and the gate again after every call that changes them. */
export function useCommunityRefresh(): () => Promise<unknown> {
  const queries = useQueryClient();
  return () => Promise.all([keys.commands.communityCatalogue, keys.commands.communityGate, keys.commands.plugins, keys.ui.all].map((queryKey) => queries.invalidateQueries({ queryKey })));
}

export function useCommunityGate(): { readonly gate: CommunityGate | null; readonly set: (gate: CommunityGate) => void; readonly pending: boolean; readonly error: unknown } {
  const client = useClient();
  const refresh = useCommunityRefresh();
  const read = useQuery({ queryKey: keys.commands.communityGate, queryFn: () => client.plugins.communityGate.get({}), retry: false });
  const write = useMutation({ mutationFn: (gate: CommunityGate) => client.plugins.communityGate.set({ gate }), onSettled: refresh });
  return { gate: read.data?.gate ?? null, set: (gate) => write.mutate(gate), pending: write.isPending, error: write.error ?? read.error };
}

/** The gate screen: while the gate is restricted it says what turning it on means, and the button turns it on. Allowed, one line with a way back. */
export function GatePanel({ gate, pending, onSet }: { gate: CommunityGate; pending: boolean; onSet: (gate: CommunityGate) => void }) {
  if (gate === CommunityGate.Allowed) {
    return (
      <div role="status" data-community-gate={gate} className="flex items-center justify-between gap-2 rounded-md border px-3 py-2 text-sm">
        <span>Community plugins are on.</span>
        <Button type="button" size="sm" variant="outline" disabled={pending} onClick={() => onSet(CommunityGate.Restricted)}>
          Turn off community plugins
        </Button>
      </div>
    );
  }
  return (
    <section role="region" aria-label="Turn on community plugins" data-community-gate={gate} className="flex flex-col gap-2 rounded-xl border bg-card p-4 text-sm">
      <h3 className="font-semibold">Turn on community plugins</h3>
      <p>
        Community plugins are off
        <DefaultMark variant="text" />. You can look at them, but you cannot install or turn on one.</p>
      <ul className="list-disc pl-5 text-muted-foreground">
        <li>Community code runs in the app with your permissions.</li>
        <li>Install only code that you trust.</li>
        <li>Safe mode still turns all of them off, and it wins.</li>
      </ul>
      <div>
        <Button type="button" disabled={pending} onClick={() => onSet(CommunityGate.Allowed)}>
          Turn on community plugins
        </Button>
      </div>
    </section>
  );
}

// ── the install, update and add dialog ──────────────────────────────────────────────────────────────────────────────────

const fromInspect = (inspected: { version: string; repo: string; sha256: string; capabilities: string[] }): Approval => ({ ...inspected, hashChanged: false, capabilitiesChanged: false });

/** The dialog and the calls behind it. Each step has a request number; an answer of an older step is dropped by the reducer. */
export function useCommunityFlow(): { readonly state: FlowState; readonly open: (target: FlowTarget) => void; readonly confirmWarning: () => void; readonly approve: () => void; readonly close: () => void } {
  const client = useClient();
  const refresh = useCommunityRefresh();
  const [state, dispatch] = useReducer(flowReducer, IDLE_FLOW);
  const counter = useRef(0);
  const community = client.marketplace.community;
  const fail = (request: number, error: unknown) => dispatch({ type: "failed", request, message: problemOf(error) });
  const settled = (request: number, done: { changed: boolean; message: string; needsTrust: unknown }) => {
    dispatch(done.changed || done.needsTrust === null ? { type: "installed", request, message: done.message } : { type: "failed", request, message: done.message });
    void refresh();
  };
  // what the first call of a target answers: a thing to approve, or (when nothing needs approval) the end
  const look = async (target: FlowTarget, request: number): Promise<void> => {
    try {
      if (target.kind === FlowKind.Install) {
        dispatch({ type: "inspected", request, approval: fromInspect(await community.inspect({ id: target.id })) });
        return;
      }
      if (target.kind === FlowKind.Update) {
        await community.updateCheck({ id: target.id });
      }
      const done = target.kind === FlowKind.Update ? await community.update({ id: target.id, trusted: false }) : await community.addUrl({ url: target.url, trusted: false });
      if (done.needsTrust === null) {
        settled(request, done);
      } else {
        dispatch({ type: "inspected", request, approval: done.needsTrust });
      }
    } catch (error) {
      fail(request, error);
    }
  };
  const open = (target: FlowTarget): void => {
    const request = ++counter.current;
    dispatch({ type: "open", target, request });
    if (target.kind !== FlowKind.Url) {
      void look(target, request);
    }
  };
  const confirmWarning = (): void => {
    if (state.phase === FlowPhase.Warning) {
      dispatch({ type: "confirm_warning", request: state.request });
      void look(state.target, state.request);
    }
  };
  const approve = (): void => {
    if (state.phase !== FlowPhase.NeedsTrust) {
      return;
    }
    const { target, request, approval } = state;
    dispatch({ type: "approve", request });
    const pinned = { version: approval.version, sha256: approval.sha256, trusted: true };
    const call = target.kind === FlowKind.Install ? community.install({ id: target.id, ...pinned }) : target.kind === FlowKind.Update ? community.update({ id: target.id, trusted: true }) : community.addUrl({ url: target.url, ...pinned });
    call.then((done) => settled(request, done), (error: unknown) => fail(request, error));
  };
  return { state, open, confirmWarning, approve, close: () => dispatch({ type: "close" }) };
}

const targetName = (target: FlowTarget): string => (target.kind === FlowKind.Url ? target.url : target.id);
const TITLES: Record<FlowTarget["kind"], string> = { install: "Install", update: "Update", url: "Add from GitHub URL" };

function ApprovalBody({ approval }: { approval: Approval }) {
  const link = repoLink(approval.repo);
  return (
    <div className="flex flex-col gap-2 text-sm" data-flow-approval>
      <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1">
        <dt className="text-muted-foreground">Version</dt>
        <dd>v{approval.version}</dd>
        <dt className="text-muted-foreground">Source</dt>
        <dd className="truncate">
          {link === null ? (
            approval.repo
          ) : (
            <a href={link} target="_blank" rel="noreferrer" className="underline">
              {approval.repo}
            </a>
          )}
        </dd>
        <dt className="text-muted-foreground">Code hash</dt>
        <dd className="font-mono text-xs break-all">{approval.sha256}</dd>
      </dl>
      {approval.hashChanged ? <p className="text-destructive">The code file is not the one you approved before.</p> : null}
      {approval.capabilitiesChanged ? <p className="text-destructive">It asks for other permissions than before.</p> : null}
      <span className="text-xs font-medium text-muted-foreground">What it asks for</span>
      <ul aria-label="What it asks for" className="flex flex-col gap-1">
        {approval.capabilities.length === 0 ? <li>Nothing.</li> : null}
        {approval.capabilities.map((capability) => (
          <li key={capability} data-asks={capability}>
            {capabilityWords(capability)}
            {isIsolatedCapability(capability) ? <span className="block text-muted-foreground">{ISOLATION_WORDS}</span> : null}
          </li>
        ))}
      </ul>
      <p className="text-muted-foreground">Nothing is allowed until you approve each permission after the install.</p>
    </div>
  );
}

export function FlowDialog({ flow }: { flow: ReturnType<typeof useCommunityFlow> }) {
  const { state } = flow;
  if (state.phase === FlowPhase.Idle) {
    return null;
  }
  const update = state.target.kind === FlowKind.Update;
  return (
    <Dialog open onOpenChange={(open) => (open ? undefined : flow.close())}>
      <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-lg" aria-label={`${TITLES[state.target.kind]} ${targetName(state.target)}`}>
        <DialogHeader>
          <DialogTitle>
            {TITLES[state.target.kind]} {state.target.kind === FlowKind.Url ? "" : targetName(state.target)}
          </DialogTitle>
          <DialogDescription>{state.phase === FlowPhase.Warning ? targetName(state.target) : "Read what it asks for, then decide."}</DialogDescription>
        </DialogHeader>
        {state.phase === FlowPhase.Warning ? (
          <p role="alert" className="text-sm text-destructive">
            This plugin was not reviewed. Nobody checked it.
          </p>
        ) : null}
        {state.phase === FlowPhase.Inspecting ? <p role="status" className="text-sm">Looking at it.</p> : null}
        {state.phase === FlowPhase.NeedsTrust || state.phase === FlowPhase.Installing ? <ApprovalBody approval={state.approval} /> : null}
        {state.phase === FlowPhase.Installing ? <p role="status" className="text-sm">{update ? "Updating." : "Installing."}</p> : null}
        {state.phase === FlowPhase.Done ? <p role="status" className="text-sm">{state.message}</p> : null}
        {state.phase === FlowPhase.Failed ? <ProblemAlert message={state.message} /> : null}
        <DialogFooter>
          {state.phase === FlowPhase.Warning ? <Button type="button" variant="destructive" onClick={flow.confirmWarning}>I understand. Continue</Button> : null}
          {state.phase === FlowPhase.NeedsTrust ? <Button type="button" onClick={flow.approve}>{update ? "Approve and update" : "Approve and install"}</Button> : null}
          {state.phase === FlowPhase.Done || state.phase === FlowPhase.Failed ? (
            <Button type="button" onClick={flow.close}>Close</Button>
          ) : state.phase === FlowPhase.Warning || state.phase === FlowPhase.NeedsTrust ? (
            <Button type="button" variant="outline" onClick={flow.close}>Cancel</Button>
          ) : null}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/** The first step of Add from GitHub URL: the address. The second warning and the confirm step are in the flow dialog that follows. */
export function UrlDialog({ onContinue, onClose }: { onContinue: (url: string) => void; onClose: () => void }) {
  const [url, setUrl] = useState("");
  const ready = url.trim() !== "";
  return (
    <Dialog open onOpenChange={(open) => (open ? undefined : onClose())}>
      <DialogContent className="sm:max-w-lg" aria-label="Add from GitHub URL">
        <DialogHeader>
          <DialogTitle>Add from GitHub URL</DialogTitle>
          <DialogDescription>Type the GitHub address of a plugin, for example https://github.com/owner/repo.</DialogDescription>
        </DialogHeader>
        <Input type="url" value={url} placeholder="https://github.com/owner/repo" aria-label="GitHub URL" onChange={(event) => setUrl(event.target.value)} />
        <DialogFooter>
          <Button type="button" disabled={!ready} onClick={() => onContinue(url.trim())}>Continue</Button>
          <Button type="button" variant="outline" onClick={onClose}>Cancel</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

// ── the cards ───────────────────────────────────────────────────────────────────────────────────────────────────────────

function Card({ entry, gate, busy, onButton }: { entry: CatalogueEntry; gate: CommunityGate; busy: boolean; onButton: (entry: CatalogueEntry, button: CardButton) => void }) {
  const link = repoLink(entry.repo);
  return (
    <div data-slot="extension-row" data-catalogue-card={entry.id} data-state={entry.state}>
      <SettingsRow
        label={
          <span className="flex min-w-0 flex-wrap items-center gap-2">
            {entry.title}
            <Badge variant="outline">From a marketplace</Badge>
            {entry.version === null ? null : <span className="text-xs text-muted-foreground">v{entry.version}</span>}
            <Badge variant={entry.state === "failed" ? "destructive" : "secondary"}>{CARD_STATE_WORDS[entry.state]}</Badge>
          </span>
        }
        description={
          <>
            {entry.description === "" ? null : <span className="block">{entry.description}</span>}
            <span className="block">
              By {entry.author}.{" "}
              {link === null ? null : (
                <a href={link} target="_blank" rel="noreferrer" className="underline">
                  Source
                </a>
              )}
            </span>
          </>
        }
      >
        <div className="flex items-center gap-2">
          {cardActions(entry, gate).map((action) => (
            <Button
              key={action.button}
              type="button"
              size="sm"
              variant={action.button === CardButton.Remove || action.button === CardButton.Decline ? "ghost" : "outline"}
              disabled={busy || action.disabledReason !== null}
              title={action.disabledReason ?? undefined}
              aria-label={`${action.label} ${entry.title}`}
              onClick={() => onButton(entry, action.button)}
            >
              {action.label}
            </Button>
          ))}
        </div>
      </SettingsRow>
      {gate === CommunityGate.Restricted && cardActions(entry, gate).some((action) => action.disabledReason !== null) ? <p className="px-4 pb-2 text-xs text-muted-foreground">Turn on community plugins first.</p> : null}
    </div>
  );
}

/** What Remove just did, so Undo can install the same version again. */
export type RemovedCard = { readonly id: string; readonly name: string; readonly version: string | null };

export function BrowseView({ search, gate, flow, onRemoved }: { search: string; gate: CommunityGate; flow: ReturnType<typeof useCommunityFlow>; onRemoved: (removed: RemovedCard) => void }) {
  const client = useClient();
  const refresh = useCommunityRefresh();
  const catalogue = useQuery({ queryKey: keys.commands.communityCatalogue, queryFn: () => client.plugins.catalogue.list({}), retry: false });
  const toggle = useMutation({
    mutationFn: (call: { id: string; enabled: boolean }) => client.marketplace.setEnabled({ ref: `${call.id}@community`, enabled: call.enabled }),
    onSettled: refresh,
  });
  const remove = useMutation({
    mutationFn: (entry: CatalogueEntry) => client.marketplace.community.uninstall({ id: entry.id }),
    onSuccess: (_done, entry) => onRemoved({ id: entry.id, name: entry.title, version: entry.version }),
    onSettled: refresh,
  });
  const onButton = (entry: CatalogueEntry, button: CardButton): void => {
    switch (button) {
      case CardButton.Install:
      case CardButton.Approve:
      case CardButton.Retry:
        flow.open({ kind: FlowKind.Install, id: entry.id });
        return;
      case CardButton.Update:
        flow.open({ kind: FlowKind.Update, id: entry.id });
        return;
      case CardButton.Enable:
        toggle.mutate({ id: entry.id, enabled: true });
        return;
      case CardButton.Disable:
        toggle.mutate({ id: entry.id, enabled: false });
        return;
      case CardButton.Remove:
        remove.mutate(entry);
        return;
      case CardButton.Decline:
        void refresh();
        return;
    }
  };
  const items = browseEntries(catalogue.data?.items ?? [], search);
  const problem = toggle.error ?? remove.error ?? catalogue.error;
  const busy = toggle.isPending || remove.isPending;
  return (
    <div className="flex flex-col gap-4" aria-label="Browse community plugins">
      {problem === null || problem === undefined ? null : <ProblemAlert message={problemOf(problem)} />}
      {items.length > 0 ? (
        <SettingsGroup label="Browse">
          {items.map((entry) => (
            <Card key={entry.id} entry={entry} gate={gate} busy={busy} onButton={onButton} />
          ))}
        </SettingsGroup>
      ) : search.trim() !== "" ? (
        <p className="text-sm text-muted-foreground">No community plugin matches “{search.trim()}”.</p>
      ) : catalogue.isPending ? null : (
        <Empty className="border" aria-label="Nothing to browse">
          <EmptyHeader>
            <EmptyTitle>No community plugins to browse</EmptyTitle>
            <EmptyDescription>The catalogue is empty. You can still add a plugin from a GitHub URL.</EmptyDescription>
          </EmptyHeader>
        </Empty>
      )}
    </div>
  );
}
