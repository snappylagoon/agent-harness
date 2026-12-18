import { useQueryClient } from "@tanstack/react-query";
import type { QueryKey } from "@tanstack/react-query";
import { useEffect } from "react";

import type { AgentClient } from "@agent-harness/client-sdk";
import { EventType, PLUGIN_DATA_EVENT_PREFIX } from "@agent-harness/event-bus";

import { useConnection } from "../../client/ClientProvider";
import { keys } from "../../client/Query";
import type { SwapChannel } from "../../connection/Swap";
import { EVERYTHING, INVALIDATES, intersectTypes } from "./invalidation";
import {native} from "../../native/Native";
import {connectBrowserActions} from "../browser/Automation";
import type {BrowserActionFeed} from "../browser/Automation";
import {connectComputerActions} from "../computer/Automation";
import type {ComputerActionFeed} from "../computer/Automation";
import {connectComputerFacts} from "../computer/Facts";
import {dockChatSessionIds} from "../computer/Sessions";
import {dockOnScreen,onDockChange} from "../layout/useDockKeys";
import {eventHubOf} from "./EventHub";
import {createNativeHalves} from "../native/Halves";
import type {NativeHalves} from "../native/Halves";

// The ONE place where the host's event bus (`events.subscribe`) refreshes what the app shows. An event type maps to the query keys it makes stale
// (`INVALIDATES`); the keys of a burst are joined and invalidated ONCE after a short quiet time, so no screen polls and no screen invalidates
// by itself on an event. Nothing is lost between the first read and going live (the head is read, the subscribe resumes `after` it, and one
// look at everything follows), nothing after a drop (the subscribe resumes after the last seq; the SDK's `reconnected` and a `gap` item look at
// everything again). A host that has no `events.subscribe` is no error: the stream is tried again with a growing pause. A `host.restarting` event
// marks the swap pending (docs/SELF_EDIT.md, "Client rebinding"): when the stream then ends, the loop waits for the new endpoint instead of the growing
// pause, and resumes after the last seq it saw.

/** The wait that joins a burst of events into one invalidation, and the pause before a stream is opened again. Tests shorten them. */
export const busTiming = { debounceMs: 200, busyDebounceMs: 1_000, busyBurst: 20, firstPauseMs: 1_000, longestPauseMs: 30_000, swapWaitMs: 120_000 };

export { INVALIDATES };

/**
 * The wildcard row of the plugin data family: a plugin collection change wake is `plugin.<plugin>.<collection>.<op>`, so no exact type can be
 * listed. A plugin screen reads through the commands queries today; the key group moves to its own when the plugin data screens come.
 */
export const PLUGIN_FAMILY_INVALIDATES: readonly QueryKey[] = [keys.commands.plugins];

/** The last segment of a plugin's own "my tools or skills changed" event: `plugin.<id>.changed`. */
const PLUGIN_CHANGED_SEGMENT = "changed";

/** The row of the `plugin.<id>.changed` family, a plugin's own "my tools or skills changed" signal: the plugin list, the skills, every session's tools and the tool groups. */
export const PLUGIN_CHANGED_INVALIDATES: readonly QueryKey[] = [keys.commands.plugins, keys.commands.skills, keys.commands.toolsAll, keys.commands.toolGroups];

// Delegate/job facts can affect both child and parent; preserve their existing broad refresh until both owners are represented.
const SCOPED_SESSION_EVENTS = new Set<string>([
  EventType.SessionUpdated, EventType.TurnStarted, EventType.TurnEnded, EventType.TurnFailed, EventType.TurnCancelled,
  EventType.TurnWaiting, EventType.TurnCancelRequested, EventType.TurnSteered, EventType.TurnQueueChanged, EventType.TurnChangesRecorded,
]);

/** The keys an event type makes stale: its exact row, else the `plugin.<id>.changed` row, else the plugin data family row for a four-segment `plugin.` type. */
export function invalidatesOf(type: string, data?: unknown): readonly QueryKey[] {
  const exact = INVALIDATES[type];
  if (exact !== undefined) {
    if (!SCOPED_SESSION_EVENTS.has(type)) return exact;
    const sessionId = data !== null && typeof data === "object" && "session_id" in data ? data.session_id : null;
    if (typeof sessionId !== "string" || sessionId.trim() === "") return exact;
    const scoped = [...keys.sessions.boundaryOf(sessionId), keys.sessions.turnChanges(sessionId), keys.sessions.branchChanges(sessionId)];
    // Replace only known session prefixes. Shared lists and whole-domain recovery stay broad.
    return exact.map((key) => scoped.find((candidate) => key.length === 2 && candidate[0] === key[0] && candidate[1] === key[1]) ?? key);
  }
  if (!type.startsWith(PLUGIN_DATA_EVENT_PREFIX)) return [];
  const segments = type.split(".");
  if (segments.length === 3 && segments[2] === PLUGIN_CHANGED_SEGMENT) return PLUGIN_CHANGED_INVALIDATES;
  return segments.length === 4 ? PLUGIN_FAMILY_INVALIDATES : [];
}

// the types to subscribe to: everything that invalidates, and the restart notice (which invalidates nothing itself)
// as one pattern per topic family (`session.**`): the host takes at most 32 topic patterns, and the types are more than that. A type in a family with no entry above invalidates nothing.
/** The families the one stream of a window carries: what has an invalidation row, plus the two the event hub hands to the notification and self-edit listeners. */
export const TYPES = [...new Set([...Object.keys(INVALIDATES), EventType.HostRestarting].map((type) => `${type.split(".")[0]}.**`)), `${PLUGIN_DATA_EVENT_PREFIX}**`, "notification.**", "self_edit.**"];

const keyId = (key: QueryKey): string => JSON.stringify(key);

type Item = { readonly kind?: unknown; readonly type?: unknown;readonly data?:unknown };

/**
 * Subscribe and call `invalidate` with the union of the keys of what happened, once per burst. Returns the function that stops it (aborts the
 * stream, drops what is pending). `invalidate` gets every key at once on the first look, on a `gap` and on a reconnect.
 */
export function startBusInvalidation(client: AgentClient, invalidate: (keys: readonly QueryKey[]) => void, options: { readonly swap?: SwapChannel;readonly browser?:BrowserActionFeed;readonly computer?:ComputerActionFeed;readonly halves?:NativeHalves } = {}): () => void {
  const { swap,browser,computer,halves } = options;
  const hub = eventHubOf(client);
  const abort = new AbortController();
  const pending = new Map<string, QueryKey>();
  let burst = 0; // events marked since the last flush: a busy session (sub-agents) makes the next window longer
  let flushTimer: ReturnType<typeof setTimeout> | undefined;
  let retryTimer: ReturnType<typeof setTimeout> | undefined;
  let last = 0;
  let attempt = 0;
  let first = true;
  let types: string[] | undefined; // TYPES narrowed to what the host publishes, read once (`meta.info`); a failure or a missing field keeps all of TYPES

  const flush = (): void => {
    flushTimer = undefined;
    burst = 0;
    const list = [...pending.values()];
    pending.clear();
    if (list.length > 0 && !abort.signal.aborted) {
      invalidate(list);
    }
  };
  const mark = (list: readonly QueryKey[]): void => {
    if (abort.signal.aborted) return;
    for (const key of list) {
      pending.set(keyId(key), key);
    }
    burst += 1;
    flushTimer ??= setTimeout(flush, busTiming.debounceMs);
    if (burst === busTiming.busyBurst) { clearTimeout(flushTimer); flushTimer = setTimeout(flush, busTiming.busyDebounceMs); }
  };

  const open = async (): Promise<void> => {
    let stream: ReturnType<AgentClient["events"]["subscribe"]> | undefined;
    try {
      if (types === undefined) {
        const hostTypes = await client.meta.info().then((info) => info.features.eventTypes, () => undefined);
        types = intersectTypes(TYPES, hostTypes);
      }
      if (first) {
        // the head first, then resume after it: an event committed between this read and going live is replayed, not lost
        last = (await client.events.read({ types, limit: 1 })).head;
      }
      if (abort.signal.aborted) return;
      stream = client.events.subscribe({ types, after: String(last) }, { signal: abort.signal, onReconnected: () => {if(!abort.signal.aborted){mark(EVERYTHING);hub.reset();browser?.disconnect();browser?.reconcile();computer?.disconnect();halves?.lost();computer?.reconcile();halves?.start();}} });
      hub.reset();browser?.reconcile();computer?.reconcile();halves?.start();
      if (first) {
        first = false;
        mark(EVERYTHING); // what was fetched before the head was read
      }
      for await (const item of stream) {
        attempt = 0;
        const one = item as Item;
        if (one.kind === "gap") {
          mark(EVERYTHING);hub.reset();
          browser?.disconnect();browser?.reconcile();computer?.disconnect();halves?.lost();computer?.reconcile();halves?.start();
        } else if (one.type === EventType.HostRestarting) {
          browser?.disconnect();computer?.disconnect();halves?.lost();
          swap?.markPending(); // the stream is expected to drop next
        } else {
          browser?.fact(one);computer?.fact(one);hub.publish(one);
          mark(invalidatesOf(String(one.type), one.data));
        }
      }
    } catch {
      // a dropped connection, or a host with no such stream: opened again below
    }
    const seen = Number(stream?.cursor ?? 0);
    if(!abort.signal.aborted){browser?.disconnect();computer?.disconnect();halves?.lost();}
    if (Number.isSafeInteger(seen) && seen > last) {
      last = seen;
    }
    if (!abort.signal.aborted && swap?.pending() === true) {
      try {
        await swap.waitForEndpoint(busTiming.swapWaitMs);
        attempt = 0;
        mark(EVERYTHING); // what happened while the old engine was going away and the new one starting
        if (!abort.signal.aborted) {
          void open(); // at once, after the last seq seen
        }
        return;
      } catch {
        // no endpoint in time: the usual pause below
      }
    }
    if (!abort.signal.aborted) {
      attempt += 1;
      retryTimer = setTimeout(() => void open(), Math.min(busTiming.longestPauseMs, busTiming.firstPauseMs * 2 ** Math.min(attempt - 1, 5)));
    }
  };
  void open();

  return () => {
    abort.abort();
    clearTimeout(flushTimer);
    clearTimeout(retryTimer);
    pending.clear();
    browser?.stop();
    void computer?.stop();void halves?.stop().catch(()=>undefined);
  };
}

/** Mount once, above the sidebar, the chat and the approvals badge. */
export function useBusInvalidation(): void {
  const { client, swap,mode } = useConnection();
  const queries = useQueryClient();
  useEffect(
    () => {
      const port=mode==="tauri"?native.browser()?.automation:undefined;
      const browser=port?connectBrowserActions(client,port):undefined;
      const computerPort=mode==="tauri"?native.computer()?.automation:undefined;
      const computer=computerPort?connectComputerActions(client,computerPort):undefined;
      const shell=mode==="tauri"?native.computer()?.shell:undefined;
      const invalidate=(list: readonly QueryKey[]): void => {
        for (const queryKey of list) {
          // refetchType 'active': only what a screen shows is read again; the rest is marked stale and read when opened
          void queries.invalidateQueries({ queryKey, refetchType: "active" });
        }
      };
      const stopFacts=shell?connectComputerFacts(client,shell,dockChatSessionIds,()=>invalidate([keys.computer.all])):undefined;
      const halves=computer?createNativeHalves([{id:"computer",bind:computer.bind,unbind:computer.unbind}],{bindWhen:dockOnScreen}):undefined;
      const stopBus=startBusInvalidation(client, invalidate, { swap,browser,computer,halves });
      const stopDock=halves?onDockChange(()=>halves.dockChanged()):undefined;
      return ()=>{stopDock?.();stopFacts?.();stopBus();};
    },
    [client, swap, queries,mode],
  );
}
