import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef } from "react";

import type { AgentClient } from "@agent-harness/client-sdk";

import { useClient } from "../client/ClientProvider";
import { keys } from "../client/Query";
import { retainModules } from "../modules/Loader";
import { markUiContributionsSynced } from "../features/board/Available";
import { contributionsOf } from "./Manifest";
import type { UiView } from "./Manifest";
import { readModuleView } from "./Narrow";
import { EntryPlaceholder } from "./Placeholder";
import { SessionNotices } from "./Notices";
import { useSlotRegistry } from "./Slot";
import { ReleaseNotice } from "./ReleaseNotice";
import { setActions, setOwnerProblems, useSession } from "./Session";
import type { NeededNewer, SkippedEntry } from "./Session";
import { APP_CONTRACT, UiSlot, isUiSlot } from "./Slots";
import type { AnyContribution, SlotRegistry } from "./Slots";

// What the host serves (`ui.contributions.list`) into the registry, by owner: each owner present gets exactly its entries, an owner that is gone
// gets none (a plugin that was unloaded). `app` is the built-ins' owner and is never touched from here. The list is refetched on mount, on focus,
// every 30 seconds (the fallback) and at once when the host pushes `ui.watch` (`ui_changed`); only an owner whose `rev` changed is replaced.

/** The owner's rev as the host served it, by owner. */
export type OwnerRevs = ReadonlyMap<string, number>;

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);

/** A stand-in for an entry that cannot be built, in the slot it names, or null when it names none this app can hold one in. */
function placeholderOf(view: UiView, reason: string): AnyContribution | null {
  const raw = isRecord(view.entry) ? view.entry : {};
  const slot = raw["slot"];
  if (typeof slot !== "string" || !isUiSlot(slot) || slot === UiSlot.SettingsTab) {
    return null;
  }
  const key = typeof raw["key"] === "string" && raw["key"] !== "" ? raw["key"] : undefined;
  if (slot === UiSlot.TurnPartTool && key === undefined) {
    return null;
  }
  const order = typeof raw["order"] === "number" && Number.isFinite(raw["order"]) ? raw["order"] : 1000;
  return { slot, id: view.id, order, ...(key === undefined ? {} : { key }), render: () => <EntryPlaceholder id={view.id} reason={reason} /> } as unknown as AnyContribution;
}

/**
 * Make the registry hold `views`, owner by owner. `known` maps the owners put in before to the rev they were put in at: it is updated. An owner whose
 * rev in `revs` equals the known one is left as it is (its entries did not change); one with no rev is always replaced.
 */
export function applyViews(registry: SlotRegistry, views: readonly UiView[], known: Map<string, number | null>, revs: OwnerRevs = new Map()): void {
  const byOwner = new Map<string, UiView[]>();
  for (const view of views) {
    if (view.owner === "app" || !view.id.startsWith(`${view.owner}/`)) {
      console.warn(`UI entry "${view.id}" skipped: its id is not under its owner`);
      continue;
    }
    byOwner.set(view.owner, [...(byOwner.get(view.owner) ?? []), view]);
  }
  for (const owner of [...known.keys()]) {
    if (!byOwner.has(owner)) {
      registry.replaceOwner(owner, []);
      setOwnerProblems(owner, [], []);
      known.delete(owner);
    }
  }
  for (const [owner, ownViews] of byOwner) {
    const rev = revs.get(owner) ?? null;
    if (rev !== null && known.get(owner) === rev) {
      continue;
    }
    const contributions: AnyContribution[] = [];
    const newer: NeededNewer[] = [];
    const skipped: SkippedEntry[] = [];
    for (const view of ownViews) {
      const made = contributionsOf(view);
      const first = made[0];
      if (first !== undefined && first.contract !== undefined && first.contract > APP_CONTRACT) {
        newer.push({ id: view.id, owner, contract: first.contract });
        continue;
      }
      const shown = first === undefined ? [placeholderOf(view, "this app cannot build it")] : made;
      if (shown[0] === null) {
        skipped.push({ id: view.id, owner });
      } else {
        contributions.push(...(shown as AnyContribution[]));
      }
    }
    registry.replaceOwner(owner, contributions);
    setOwnerProblems(owner, newer, skipped);
    known.set(owner, rev);
  }
  // A plugin whose module entries are gone loses its stylesheet and its cached import.
  if (typeof document !== "undefined") {
    retainModules(views.flatMap((view) => readModuleView(view.module) ?? []));
  }
}

/** `ui.contributions.list` for this window: with the preview plugins when asked, in safe mode when on. */
export const fetchContributions = (client: AgentClient, preview: boolean, safe: boolean) => client.ui.contributions.list({ ...(preview ? { includePreview: true } : {}), ...(safe ? { safe: true } : {}) });

/** The release the host answers from: what a later answer is compared with. */
const releaseOf = (data: { readonly contract: number; readonly manifestVersion: number }): string => `${data.contract}/${data.manifestVersion}`;

/** Keep `ui.watch` open and call `onChange` for each `ui_changed`; reopen after it ends or fails, with a growing pause. An older host has no such method: that is not an error. */
function useUiWatch(onChange: () => void): void {
  const client = useClient();
  const latest = useRef(onChange);
  latest.current = onChange;
  useEffect(() => {
    let stopped = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let close: (() => void) | undefined;
    let attempt = 0;
    const open = async (): Promise<void> => {
      try {
        const stream = client.ui.watch({});
        close = () => void stream.close();
        if (attempt > 0) {
          latest.current(); // what changed while the stream was down
        }
        for await (const _event of stream) {
          void _event;
          if (stopped) {
            return;
          }
          attempt = 1;
          latest.current();
        }
      } catch {
        // an older host, or a transport with no stream: the 30 second refetch covers it
      }
      if (!stopped) {
        attempt += 1;
        timer = setTimeout(() => void open(), Math.min(60_000, 2_000 * 2 ** Math.min(attempt, 5)));
      }
    };
    void open();
    return () => {
      stopped = true;
      clearTimeout(timer);
      close?.();
    };
  }, [client]);
}

export function UiSync() {
  const client = useClient();
  const registry = useSlotRegistry();
  const queries = useQueryClient();
  const { preview, safe } = useSession();
  const refetch = (): void => void queries.invalidateQueries({ queryKey: keys.ui.contributions });
  useUiWatch(refetch);
  useEffect(() => {
    setActions({
      retry: refetch,
      disable: async (pluginId) => {
        await client.ui.plugins.setStatus({ id: pluginId, status: "disabled" });
        await queries.invalidateQueries({ queryKey: keys.ui.all });
      },
    });
    return () => setActions(null);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [client, queries]);
  const list = useQuery({
    queryKey: keys.ui.list(preview, safe),
    queryFn: () => fetchContributions(client, preview, safe),
    // Fresh each time the window gets focus: a person who comes back sees what a plugin changed meanwhile.
    staleTime: 0,
    refetchInterval: 30_000,
    // An older host has no such method: that is an empty set, not an error to show.
    retry: false,
  });
  const known = useRef(new Map<string, number | null>());
  const revision = useRef<string | null>(null);
  const release = useRef<string | null>(null);
  const mode = useRef(`${preview}|${safe}`);
  const data = list.data;
  const changedRelease = data !== undefined && release.current !== null && release.current !== releaseOf(data);
  useEffect(() => {
    if (data === undefined) {
      return;
    }
    // A different mode (preview, safe) is a different set: start from nothing.
    const now = `${preview}|${safe}`;
    if (mode.current !== now) {
      mode.current = now;
      revision.current = null;
      for (const owner of known.current.keys()) {
        known.current.set(owner, null);
      }
    }
    // The host was replaced by another release while the app stayed open: what it serves is not applied (the app reloads to match it).
    release.current ??= releaseOf(data);
    if (release.current !== releaseOf(data) || `${data.revision}` === revision.current) {
      return;
    }
    revision.current = `${data.revision}`;
    applyViews(registry, data.items, known.current, new Map(data.owners.map((row) => [row.owner, row.rev])));
    markUiContributionsSynced(true);
  }, [data, registry, preview, safe]);
  return (
    <>
      {changedRelease ? <ReleaseNotice /> : null}
      <SessionNotices />
    </>
  );
}

