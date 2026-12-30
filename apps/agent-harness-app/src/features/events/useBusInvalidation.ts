import { useQueryClient } from "@tanstack/react-query";
import type { QueryClient, QueryKey } from "@tanstack/react-query";
import { useEffect } from "react";

import type { AgentClient } from "@agent-harness/client-sdk";
import { EventType, PLUGIN_DATA_EVENT_PREFIX } from "@agent-harness/event-bus";

import { useConnection } from "../../client/ClientProvider";
import { keys } from "../../client/Query";
import type { SwapChannel } from "../../connection/Swap";
import { EVERYTHING, INVALIDATES, intersectTypes } from "./invalidation";
import { SESSION } from "./invalidation/Keys";
import {native} from "../../native/Native";
import {connectBrowserActions} from "../browser/Automation";
import type {BrowserActionFeed} from "../browser/Automation";
import {connectComputerActions} from "../computer/Automation";
import type {ComputerActionFeed} from "../computer/Automation";
import {connectComputerFacts} from "../computer/Facts";
import {dockChatSessionIds} from "../computer/Sessions";
import {dockOnScreen,onDockChange} from "../layout/useDockKeys";
import { applyTurnEventToAttentionMap } from "../sidebar/AttentionTiers";
import type { AttentionItem } from "../sidebar/Grouping";
import { recordForgeEvent } from "./ForgeRevisions";
import { createVisibleInvalidator } from "./VisibleInvalidate";
import {eventHubOf} from "./EventHub";
import {createNativeHalves} from "../native/Halves";
import type {NativeHalves} from "../native/Halves";


export const busTiming = { debounceMs: 200, busyDebounceMs: 1_000, busyBurst: 20, worktreeDebounceMs: 500, firstPauseMs: 1_000, longestPauseMs: 30_000, swapWaitMs: 120_000 };

export { INVALIDATES };

export const PLUGIN_FAMILY_INVALIDATES: readonly QueryKey[] = [keys.commands.plugins];

const PLUGIN_CHANGED_SEGMENT = "changed";

export const PLUGIN_CHANGED_INVALIDATES: readonly QueryKey[] = [keys.commands.plugins, keys.commands.skills, keys.commands.toolsAll, keys.commands.toolGroups];

const SCOPED_SESSION_EVENTS = new Set<string>([
  EventType.SessionUpdated, EventType.TurnStarted, EventType.TurnEnded, EventType.TurnFailed, EventType.TurnCancelled,
  EventType.TurnWaiting, EventType.TurnCancelRequested, EventType.TurnSteered, EventType.TurnQueueChanged, EventType.TurnChangesRecorded,
]);

/** The task folder and worktree events: each says which project changed, and the app joins them in a longer window. */
export const WORKTREE_FAMILY = new Set<string>([EventType.ProjectWorktreesChanged, EventType.TaskFolderChanged]);

const PROJECT_SCOPED_EVENTS = new Set<string>([...WORKTREE_FAMILY, EventType.TaskFolderCreated, EventType.TaskFolderRemoved]);

const projectIdOf = (data: unknown): string | null => {
  const id = data !== null && typeof data === "object" && "project_id" in data ? data.project_id : null;
  return typeof id === "string" && id.trim() !== "" ? id : null;
};

/** The queries one project's workspaces and worktrees feed: its workspaces (with lineage), their status and its branches. */
export const projectWorkspaceKeys = (projectId: string): readonly QueryKey[] => [
  keys.projects.workspaces(projectId),
  keys.projects.workspaceLineage(projectId),
  keys.projects.workspaceStatus(projectId),
  keys.projects.gitBranchesOf(projectId),
];

export function invalidatesOf(type: string, data?: unknown): readonly QueryKey[] {
  const exact = INVALIDATES[type];
  if (exact !== undefined) {
    if (PROJECT_SCOPED_EVENTS.has(type)) {
      const projectId = projectIdOf(data);
      if (projectId === null) return exact;
      const scoped = projectWorkspaceKeys(projectId);
      if (type === EventType.TaskFolderCreated) return [...scoped, keys.projects.summaries];
      if (type === EventType.TaskFolderRemoved) return [...scoped, keys.projects.summaries, ...SESSION];
      return scoped;
    }
    if (!SCOPED_SESSION_EVENTS.has(type)) return exact;
    const sessionId = data !== null && typeof data === "object" && "session_id" in data ? data.session_id : null;
    if (typeof sessionId !== "string" || sessionId.trim() === "") return exact;
    const scoped = [...keys.sessions.boundaryOf(sessionId), keys.sessions.turnChanges(sessionId), keys.sessions.branchChanges(sessionId)];
    // The active feed reconciles the final row. An end event changes neither
    // branch membership nor the timeline graph. Keep broad recovery for gaps.
    const terminal = type === EventType.TurnEnded || type === EventType.TurnFailed || type === EventType.TurnCancelled;
    const wanted = terminal ? exact.filter(key => key[0] !== keys.tree.all[0] &&
      !(key[0] === "sessions" && (key[1] === "thread" || key[1] === "turns" || key[1] === "timelines"))) : exact;
    return wanted.map((key) => scoped.find((candidate) => key.length === 2 && candidate[0] === key[0] && candidate[1] === key[1]) ?? key);
  }
  if (!type.startsWith(PLUGIN_DATA_EVENT_PREFIX)) return [];
  const segments = type.split(".");
  if (segments.length === 3 && segments[2] === PLUGIN_CHANGED_SEGMENT) return PLUGIN_CHANGED_INVALIDATES;
  return segments.length === 4 ? PLUGIN_FAMILY_INVALIDATES : [];
}

// The protocol counts every pattern, including duplicates, against the 32-topic limit.
export const TYPES = [...new Set([
  ...[...Object.keys(INVALIDATES), EventType.HostRestarting].map((type) => type.split(".")[0] + ".**"),
  PLUGIN_DATA_EVENT_PREFIX + "**", "notification.**", "self_edit.**",
])];

const keyId = (key: QueryKey): string => JSON.stringify(key);

type Item = { readonly kind?: unknown; readonly type?: unknown; readonly time?: unknown; readonly data?: unknown };

export type BusInvalidationOptions = {
  readonly swap?: SwapChannel;
  readonly browser?: BrowserActionFeed;
  readonly computer?: ComputerActionFeed;
  readonly halves?: NativeHalves;
  readonly queries?: Pick<QueryClient, "setQueriesData"> & Partial<Pick<QueryClient, "getQueryCache">>;
};

export function startBusInvalidation(client: AgentClient, invalidate: (keys: readonly QueryKey[], exact?: boolean) => void, options: BusInvalidationOptions = {}): () => void {
  const { swap, browser, computer, halves, queries } = options;
  const hub = eventHubOf(client);
  const abort = new AbortController();
  const pending = new Map<string, QueryKey>();
  const slow = new Map<string, QueryKey>();
  let slowTimer: ReturnType<typeof setTimeout> | undefined;
  let burst = 0;
  let flushTimer: ReturnType<typeof setTimeout> | undefined;
  let retryTimer: ReturnType<typeof setTimeout> | undefined;
  let last = 0;
  let attempt = 0;
  let first = true;
  let types: string[] | undefined;

  const flush = (): void => {
    flushTimer = undefined;
    burst = 0;
    const list = [...pending.values()];
    pending.clear();
    if (list.length > 0 && !abort.signal.aborted) {
      invalidate(list);
    }
  };
  const flushSlow = (): void => {
    slowTimer = undefined;
    const list = [...slow.values()];
    slow.clear();
    if (list.length > 0 && !abort.signal.aborted) invalidate(list);
  };
  const markSlow = (list: readonly QueryKey[]): void => {
    if (abort.signal.aborted) return;
    for (const key of list) slow.set(keyId(key), key);
    slowTimer ??= setTimeout(flushSlow, busTiming.worktreeDebounceMs);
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
        last = (await client.events.read({ types, limit: 1 })).head;
      }
      if (abort.signal.aborted) return;
      // Capture before opening, not when a delayed invalidation flushes: queries
      // mounted after subscribe are covered by replay from `last` and live facts.
      const cache = first ? queries?.getQueryCache?.() : undefined;
      const initial = cache === undefined ? undefined : [...new Map(EVERYTHING.flatMap(queryKey =>
        cache.findAll({ queryKey }).map(query => [query.queryHash, query.queryKey] as const),
      )).values()];
      stream = client.events.subscribe({ types, after: String(last) }, { signal: abort.signal, onReconnected: () => {if(!abort.signal.aborted){mark(EVERYTHING);hub.reset();browser?.disconnect();browser?.reconcile();computer?.disconnect();halves?.lost();computer?.reconcile();halves?.start();}} });
      hub.reset();browser?.reconcile();computer?.reconcile();halves?.start();
      if (first) {
        first = false;
        // Exact keys exclude later descendants of an existing cache key too.
        if (initial === undefined) mark(EVERYTHING);
        else if (initial.length > 0 && !abort.signal.aborted) invalidate(initial, true);
      }
      for await (const item of stream) {
        attempt = 0;
        const one = item as Item;
        if (one.kind === "gap") {
          mark(EVERYTHING);hub.reset();
          browser?.disconnect();browser?.reconcile();computer?.disconnect();halves?.lost();computer?.reconcile();halves?.start();
        } else if (one.type === EventType.HostRestarting) {
          browser?.disconnect();computer?.disconnect();halves?.lost();
          swap?.markPending();
        } else {
          browser?.fact(one);computer?.fact(one);hub.publish(one);
          const type = String(one.type);
          recordForgeEvent(type, one.data);
          queries?.setQueriesData<ReadonlyMap<string, AttentionItem>>(
            { queryKey: keys.sessions.attentionAll },
            (old) => old === undefined ? old : applyTurnEventToAttentionMap(old, { type, time: typeof one.time === "string" ? one.time : undefined, data: one.data }),
          );
          const wanted = invalidatesOf(type, one.data);
          if (WORKTREE_FAMILY.has(type) && projectIdOf(one.data) !== null) markSlow(wanted); else mark(wanted);
        }
      }
    } catch (error) {
      if (!abort.signal.aborted && attempt === 0) console.warn("Event subscription interrupted", error);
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
        mark(EVERYTHING);
        if (!abort.signal.aborted) {
          void open();
        }
        return;
      } catch {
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
    clearTimeout(slowTimer);
    clearTimeout(retryTimer);
    pending.clear();slow.clear();
    browser?.stop();
    void computer?.stop();void halves?.stop().catch(()=>undefined);
  };
}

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
      const visible=createVisibleInvalidator(queries,typeof document==="undefined"?undefined:document);
      const invalidate=visible.invalidate;
      const stopFacts=shell?connectComputerFacts(client,shell,dockChatSessionIds,()=>invalidate([keys.computer.all])):undefined;
      const halves=computer?createNativeHalves([{id:"computer",bind:computer.bind,unbind:computer.unbind}],{bindWhen:dockOnScreen}):undefined;
      const stopBus=startBusInvalidation(client, invalidate, { swap,browser,computer,halves,queries });
      const stopDock=halves?onDockChange(()=>halves.dockChanged()):undefined;
      return ()=>{stopDock?.();stopFacts?.();stopBus();visible.stop();};
    },
    [client, swap, queries,mode],
  );
}
