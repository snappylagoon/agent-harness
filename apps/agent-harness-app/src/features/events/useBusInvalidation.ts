import { useQueryClient } from "@tanstack/react-query";
import type { QueryKey } from "@tanstack/react-query";
import { useEffect } from "react";

import type { AgentClient } from "@agent-harness/client-sdk";
import { EventType, PLUGIN_DATA_EVENT_PREFIX } from "@agent-harness/event-bus";

import { useConnection } from "../../client/ClientProvider";
import type { SwapChannel } from "../../connection/Swap";
import { keys } from "../../client/Query";
import {native} from "../../native/Native";
import {connectBrowserActions} from "../browser/Automation";
import type {BrowserActionFeed} from "../browser/Automation";

// The ONE place where the host's event bus (`events.subscribe`) refreshes what the app shows. An event type maps to the query keys it makes stale
// (`INVALIDATES`); the keys of a burst are joined and invalidated ONCE after a short quiet time, so no screen polls and no screen invalidates
// by itself on an event. Nothing is lost between the first read and going live (the head is read, the subscribe resumes `after` it, and one
// look at everything follows), nothing after a drop (the subscribe resumes after the last seq; the SDK's `reconnected` and a `gap` item look at
// everything again). A host that has no `events.subscribe` is no error: the stream is tried again with a growing pause. A `host.restarting` event
// marks the swap pending (docs/SELF_EDIT.md, "Client rebinding"): when the stream then ends, the loop waits for the new endpoint instead of the growing
// pause, and resumes after the last seq it saw.

/** The wait that joins a burst of events into one invalidation, and the pause before a stream is opened again. Tests shorten them. */
export const busTiming = { debounceMs: 200, firstPauseMs: 1_000, longestPauseMs: 30_000, swapWaitMs: 120_000 };

const EVERYTHING: readonly QueryKey[] = [keys.sessions.all, keys.approvals.all, keys.usage.all, keys.tree.all, keys.agents.all, keys.memory.all, keys.projects.all, keys.issues.all, keys.automation.all, keys.browser.all];
const SESSION = [keys.sessions.all, keys.tree.all];
/** A session made, changed or deleted changes the chat counts and last activity the projects page shows (`projects.summaries`). */
const SESSION_COUNTED = [...SESSION, keys.projects.summaries];
const PROJECT = [keys.projects.all, ...SESSION, keys.issues.all];
const TURN_ENDED = [keys.sessions.all, keys.approvals.all, keys.usage.all, keys.tree.all, keys.agents.all];
const DELEGATE = [keys.sessions.all, keys.tree.all, keys.agents.all];

/** What each event type makes stale. The queue and the transcript are under `sessions`; a turn may start delegates, so the agents follow it. */
export const INVALIDATES: Readonly<Record<string, readonly QueryKey[]>> = {
  [EventType.BrowserActionChanged]: [keys.browser.all],
  [EventType.BrowserLoginWallDetected]: [keys.browser.all],
  [EventType.BrowserPersonResumed]: [keys.browser.all],
  [EventType.BrowserGrantChanged]: [keys.browser.all],
  [EventType.AutomationScriptChanged]: [keys.automation.all],
  [EventType.AutomationRunChanged]: [keys.automation.all],
  [EventType.AutomationGrantChanged]: [keys.automation.all],
  [EventType.AutomationArtifactChanged]: [keys.automation.all],
  [EventType.ProjectCreated]: [keys.projects.all],
  [EventType.TaskFolderCreated]: [keys.projects.all],
  [EventType.TaskFolderChanged]: [keys.projects.all],
  [EventType.TaskFolderRemoved]: [keys.projects.all, ...SESSION],
  [EventType.ProjectWorktreesChanged]: [keys.projects.all],
  [EventType.ProjectUpdated]: [keys.projects.all, ...SESSION],
  [EventType.ProjectDeleted]: PROJECT,
  [EventType.SessionProjectChanged]: PROJECT,
  [EventType.SessionCreated]: SESSION_COUNTED,
  [EventType.SessionUpdated]: [...SESSION_COUNTED, keys.agents.all],
  [EventType.SessionDeleted]: [...SESSION_COUNTED, keys.agents.all, keys.automation.all, keys.browser.all],
  [EventType.TurnStarted]: DELEGATE,
  [EventType.TurnEnded]: TURN_ENDED,
  [EventType.TurnFailed]: TURN_ENDED,
  [EventType.TurnCancelled]: TURN_ENDED,
  [EventType.TurnWaiting]: [keys.sessions.all, keys.approvals.all],
  [EventType.JobStarted]: DELEGATE,
  [EventType.JobFinished]: DELEGATE,
  [EventType.JobFailed]: DELEGATE,
  [EventType.DelegateStarted]: DELEGATE,
  [EventType.DelegateFinished]: DELEGATE,
  [EventType.ApprovalAsked]: [keys.approvals.all, keys.sessions.all],
  [EventType.ApprovalSettled]: [keys.approvals.all, keys.sessions.all],
  [EventType.MemoryChanged]: [keys.memory.all],
  [EventType.ToolGroupsChanged]: [keys.commands.toolsAll, keys.commands.toolGroups],
  [EventType.ScriptToolsChanged]: [keys.commands.toolsAll, keys.commands.toolGroups, keys.commands.skills],
  [EventType.BrowserProfilesChanged]: [keys.commands.browserProfiles],
};

/**
 * The wildcard row of the plugin data family: a plugin collection change wake is `plugin.<plugin>.<collection>.<op>`, so no exact type can be
 * listed. A plugin screen reads through the commands queries today; the key group moves to its own when the plugin data screens come.
 */
export const PLUGIN_FAMILY_INVALIDATES: readonly QueryKey[] = [keys.commands.plugins];

/** The keys an event type makes stale: its exact row, else the plugin data family row for a four-segment `plugin.` type. */
export function invalidatesOf(type: string): readonly QueryKey[] {
  const exact = INVALIDATES[type];
  if (exact !== undefined) return exact;
  return type.startsWith(PLUGIN_DATA_EVENT_PREFIX) && type.split(".").length === 4 ? PLUGIN_FAMILY_INVALIDATES : [];
}

// the types to subscribe to: everything that invalidates, and the restart notice (which invalidates nothing itself)
// as one pattern per topic family (`session.**`): the host takes at most 32 topic patterns, and the types are more than that. A type in a family with no entry above invalidates nothing.
export const TYPES = [...new Set([...Object.keys(INVALIDATES), EventType.HostRestarting].map((type) => `${type.split(".")[0]}.**`)), `${PLUGIN_DATA_EVENT_PREFIX}**`];

const keyId = (key: QueryKey): string => JSON.stringify(key);

type Item = { readonly kind?: unknown; readonly type?: unknown;readonly data?:unknown };

/**
 * Subscribe and call `invalidate` with the union of the keys of what happened, once per burst. Returns the function that stops it (aborts the
 * stream, drops what is pending). `invalidate` gets every key at once on the first look, on a `gap` and on a reconnect.
 */
export function startBusInvalidation(client: AgentClient, invalidate: (keys: readonly QueryKey[]) => void, options: { readonly swap?: SwapChannel;readonly browser?:BrowserActionFeed } = {}): () => void {
  const { swap,browser } = options;
  const abort = new AbortController();
  const pending = new Map<string, QueryKey>();
  let flushTimer: ReturnType<typeof setTimeout> | undefined;
  let retryTimer: ReturnType<typeof setTimeout> | undefined;
  let last = 0;
  let attempt = 0;
  let first = true;

  const flush = (): void => {
    flushTimer = undefined;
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
    flushTimer ??= setTimeout(flush, busTiming.debounceMs);
  };

  const open = async (): Promise<void> => {
    let stream: ReturnType<AgentClient["events"]["subscribe"]> | undefined;
    try {
      if (first) {
        // the head first, then resume after it: an event committed between this read and going live is replayed, not lost
        last = (await client.events.read({ types: TYPES, limit: 1 })).head;
      }
      if (abort.signal.aborted) return;
      stream = client.events.subscribe({ types: TYPES, after: String(last) }, { signal: abort.signal, onReconnected: () => {if(!abort.signal.aborted){mark(EVERYTHING);browser?.disconnect();browser?.reconcile();}} });
      browser?.reconcile();
      if (first) {
        first = false;
        mark(EVERYTHING); // what was fetched before the head was read
      }
      for await (const item of stream) {
        attempt = 0;
        const one = item as Item;
        if (one.kind === "gap") {
          mark(EVERYTHING);
          browser?.disconnect();browser?.reconcile();
        } else if (one.type === EventType.HostRestarting) {
          browser?.disconnect();
          swap?.markPending(); // the stream is expected to drop next
        } else {
          browser?.fact(one);
          mark(invalidatesOf(String(one.type)));
        }
      }
    } catch {
      // a dropped connection, or a host with no such stream: opened again below
    }
    const seen = Number(stream?.cursor ?? 0);
    if(!abort.signal.aborted)browser?.disconnect();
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
      return startBusInvalidation(client, (list) => {
        for (const queryKey of list) {
          void queries.invalidateQueries({ queryKey });
        }
      }, { swap,browser });
    },
    [client, swap, queries,mode],
  );
}
