import { afterEach, beforeEach, describe, expect, test } from "bun:test";

import { EventType } from "@agent-harness/event-bus";
import type { AgentClient } from "@agent-harness/client-sdk";

import { createDemoBackend } from "@agent-harness/app/demo/Backend";
import type { DemoOptions } from "@agent-harness/app/demo/Backend";
import { createEndpointRef } from "@agent-harness/client-sdk";
import { createSwapChannel } from "@agent-harness/app/connection/Swap";
import { NO_UI_EFFECT } from "@agent-harness/app/features/events/invalidation";
import { INVALIDATES, PLUGIN_CHANGED_INVALIDATES, PLUGIN_FAMILY_INVALIDATES, TYPES, invalidatesOf, busTiming, startBusInvalidation } from "@agent-harness/app/features/events/useBusInvalidation";
import { keys } from "@agent-harness/app/client/Query";
import { labelKeys } from "@agent-harness/app/features/labels/Model";
import { forgeRevisionKey, getRevision, recordForgeEvent, resetRevisions } from "@agent-harness/app/features/events/ForgeRevisions";

import { sleep, until } from "./CountingClient";


const saved = { ...busTiming };
const stops: (() => void)[] = [];
beforeEach(() => Object.assign(busTiming, { debounceMs: 20, firstPauseMs: 10, longestPauseMs: 20, swapWaitMs: 5_000 }));
afterEach(() => {
  while (stops.length > 0) {
    stops.pop()!();
  }
  Object.assign(busTiming, saved);
});

const ids = (list: readonly (readonly unknown[])[]): string[] => list.map((key) => JSON.stringify(key)).sort();

test.each([EventType.ApprovalAsked, EventType.ApprovalSettled])("%s refreshes approval and attention data", (type) => {
  expect(invalidatesOf(type, { session_id: "root" })).toEqual([
    keys.approvals.all, keys.sessions.attentionAll, keys.sessions.activity, keys.subagents.all,
  ]);
});

test("visible browser facts use the existing single app subscription",async()=>{
 const demo=createDemoBackend({validate:true});let subscriptions=0,sync=0,disconnects=0,stopped=0;const facts:unknown[]=[];
 const events=Object.create(demo.client.events) as AgentClient["events"];
 events.subscribe=(params,options)=>{subscriptions++;return demo.client.events.subscribe(params,options);};
 const stop=startBusInvalidation({...demo.client,events} as AgentClient,()=>undefined,{browser:{fact:item=>facts.push(item),reconcile:()=>{sync++;},disconnect:()=>{disconnects++;},stop:()=>{stopped++;}}});
 try{
  await until(()=>sync===1,"initial browser reconciliation");
  await demo.bus.publish({type:EventType.BrowserActionChanged,source:"host",subject:"owned",data:{session_id:"owned-session",action_id:"owned",revision:1,state:"queued"}});
  await until(()=>facts.length===1,"one browser fact");expect(subscriptions).toBe(1);
 }finally{stop();}
 expect(stopped).toBe(1);expect(disconnects).toBe(0);
});
test("a task folder event without a project id refreshes the workspaces list and its status of every project", () => {
  const heads = INVALIDATES[EventType.TaskFolderChanged]!.map((key) => JSON.stringify(key).slice(0, -1));
  for (const key of [keys.projects.workspaces("p1"), keys.projects.workspaceStatus("p1")]) {
    expect(heads.some((head) => JSON.stringify(key).startsWith(head))).toBe(true);
  }
});
test("plugin.<id>.changed refreshes the tool groups", () => {
  expect(invalidatesOf("plugin.notes.changed")).toContainEqual(keys.commands.toolGroups);
});
test.each([
  ["plugin.notes.note.create", PLUGIN_FAMILY_INVALIDATES],
  [EventType.PluginEnabled, INVALIDATES[EventType.PluginEnabled]!],
  ["plugin.notes.changed", PLUGIN_CHANGED_INVALIDATES],
  ["plugin.notes.ping", []],
  [EventType.MemoryChanged, INVALIDATES[EventType.MemoryChanged]!],
  ["plugin.notes.note.delete", PLUGIN_FAMILY_INVALIDATES],
] as const)("invalidatesOf %s", (type, expected) => {
  expect(invalidatesOf(type)).toEqual(expected);
  expect(TYPES).toContain("plugin.**");
});
const EVERYTHING = ids([keys.sessions.all, keys.approvals.all, keys.usage.all, keys.tree.all, keys.subagents.all, keys.memory.all, keys.projects.all, keys.issues.all, keys.automation.all, keys.browser.all, keys.notifications.hookScripts, labelKeys.all]);

test.each([
  [EventType.TurnStarted, true], [EventType.TurnEnded, false], [EventType.TurnFailed, false], [EventType.TurnCancelled, false],
  [EventType.TurnWaiting, true], [EventType.TurnCancelRequested, true], [EventType.TurnSteered, true],
  [EventType.TurnQueueChanged, false], [EventType.SessionUpdated, false],
] as const)("%s targets the named session", (type, thread) => {
  const scoped = invalidatesOf(type, { session_id: "s1" });
  const matches = (key: readonly unknown[]) => scoped.some((prefix) => prefix.every((part, at) => key[at] === part));
  expect(matches(keys.sessions.get("s1"))).toBe(true);
  expect(matches(keys.sessions.thread("s1", null))).toBe(thread);
  expect(matches(keys.sessions.get("s2"))).toBe(false);
  expect(matches(keys.sessions.thread("s2", null))).toBe(false);
});

test("scoped turn completion preserves shared list, usage, approval and summary refreshes", () => {
  const scoped = invalidatesOf(EventType.TurnEnded, { session_id: "s1" });
  for (const key of [keys.tree.all, keys.sessions.timelines("s1"), ["sessions", "turns", "s1"]]) expect(scoped).not.toContainEqual(key);
  for (const key of [keys.sessions.lists, keys.usage.all, keys.approvals.all, keys.projects.summaries]) expect(scoped).toContainEqual(key);
});

test.each([undefined, null, {}, { session_id: "" }, { session_id: " " }, { session_id: 3 }])("a missing or invalid event identity preserves broad recovery: %j", (data) => {
  expect(invalidatesOf(EventType.TurnEnded, data)).toBe(INVALIDATES[EventType.TurnEnded]!);
});

test("duplicate scoped turn facts for two sessions are joined through the bus", async () => {
  const { demo, calls, start } = await world();
  await start();
  for (const sessionId of ["s1", "s1", "s2"]) {
    await demo.bus.publish({ type: EventType.TurnEnded, source: "host", subject: sessionId, data: { session_id: sessionId } });
  }
  await until(() => calls.length === 2, "scoped turn invalidation");
  expect(calls[1]).toEqual([...new Set(ids([...invalidatesOf(EventType.TurnEnded, { session_id: "s1" }), ...invalidatesOf(EventType.TurnEnded, { session_id: "s2" })]))].sort());
});

async function world(options: DemoOptions = {}) {
  const demo = createDemoBackend({ validate: true, ...options });
  const calls: string[][] = [];
  return {
    demo,
    calls,
    put: (type: string, n = 1) => demo.bus.publish({ type, source: "host", subject: "s", data: { n } }),
    start: async () => {
      stops.push(startBusInvalidation(demo.client, (list) => calls.push(ids(list))));
      await until(() => calls.length === 1, "the first look");
      await sleep(3 * busTiming.debounceMs);
    },
  };
}

describe("what an event invalidates", () => {
  test("the first look is at everything", async () => {
    const { calls, start } = await world();
    await start();
    expect(calls).toEqual([EVERYTHING]);
  });

  const cases = Object.entries(INVALIDATES).filter(([type]) => [EventType.SessionUpdated, EventType.TurnEnded, EventType.ApprovalAsked, EventType.ApprovalClaimed, EventType.ApprovalReleased, EventType.AssignmentStarted, EventType.MemoryChanged].includes(type as never));
  test.each(cases)("%s invalidates its keys once", async (type, wanted) => {
    const { calls, put, start } = await world();
    await start();
    await put(type);
    await until(() => calls.length === 2, "the invalidation");
    expect(calls[1]).toEqual(ids(wanted));
  });

  test("a burst is one invalidation with the union of the keys", async () => {
    const { calls, put, start } = await world();
    await start();
    for (let n = 0; n < 6; n += 1) {
      await put(n % 2 === 0 ? EventType.TurnEnded : EventType.ApprovalAsked, n);
    }
    await sleep(6 * busTiming.debounceMs);
    expect(calls.length).toBe(2);
    expect(calls[1]).toEqual(ids([...INVALIDATES[EventType.TurnEnded]!, ...INVALIDATES[EventType.ApprovalAsked]!].filter((key, at, all) => all.findIndex((other) => JSON.stringify(other) === JSON.stringify(key)) === at)));
  });

  test("a type the table does not list invalidates nothing", async () => {
    const { calls, put, start } = await world();
    await start();
    await put(EventType.NotificationCreated);
    await sleep(4 * busTiming.debounceMs);
    expect(calls.length).toBe(1);
  });

  test.each([
    [EventType.ProjectCreated, [keys.projects.all]],
    [EventType.TaskFolderCreated, [keys.projects.all]],
    [EventType.TaskFolderChanged, [keys.projects.all]],
    [EventType.ProjectWorktreesChanged, [keys.projects.all]],
    [EventType.TaskFolderRemoved, [keys.projects.all, keys.sessions.all, keys.tree.all]],
    [EventType.ProjectUpdated, [keys.projects.all, keys.sessions.all, keys.tree.all]],
    [EventType.SessionCreated, [keys.sessions.all, keys.tree.all, keys.projects.summaries]],
    [EventType.ProjectDeleted, [keys.projects.all, keys.sessions.all, keys.tree.all, keys.issues.all]],
    [EventType.SessionProjectChanged, [keys.projects.all, keys.sessions.all, keys.tree.all, keys.issues.all]],
    [EventType.SessionFoldersChanged, [keys.sessionFoldersAll, keys.sessions.workspaceAll]],
    [EventType.WorkspaceFoldersChanged, [keys.workspaceFolders, keys.sessionFoldersAll, keys.sessions.workspaceAll]],
    [EventType.IssueCreated, [keys.issues.all]],
    [EventType.IssueUpdated, [keys.issues.all]],
    [EventType.IssueCommented, [keys.issues.all]],
    [EventType.IssueAssigned, [keys.issues.all]],
    [EventType.BrowserActionChanged, [keys.browser.all]],
    [EventType.BrowserGrantChanged, [keys.browser.all]],
    [EventType.AutomationScriptChanged, [keys.automation.all]],
    [EventType.AutomationRunChanged, [keys.automation.all]],
    [EventType.AutomationGrantChanged, [keys.automation.all]],
    [EventType.AutomationArtifactChanged, [keys.automation.all]],
    [EventType.ToolGroupsChanged, [keys.commands.toolsAll, keys.commands.toolGroups]],
    [EventType.ScriptToolsChanged, [keys.commands.toolsAll, keys.commands.toolGroups, keys.commands.skills]],
    [EventType.BrowserProfilesChanged, [keys.commands.browserProfiles]],
    [EventType.HarnessAccountUsageChanged, [keys.usage.accounts]],
    [EventType.HarnessAvailabilityChanged, [keys.harnesses.status, keys.harnesses.models]],
    [EventType.EmbeddingChanged, [keys.config.embedding, keys.config.doctor]],
    [EventType.SystemPromptChanged, [keys.systemPrompt]],
  ] as const)("%s refreshes its owned snapshots", async (type, wanted) => {
    const { calls, put, start } = await world();
    await start();
    await put(type);
    await until(() => calls.length === 2, "project snapshot invalidation");
    expect(calls[1]).toEqual(ids(wanted));
  });

  test("local navigation requests never enter the host invalidation subscription", async () => {
    expect(INVALIDATES[EventType.UiWorkspaceNavigationRequested]).toBeUndefined();
    const { calls, put, start } = await world();
    await start();
    await put(EventType.UiWorkspaceNavigationRequested);
    await sleep(4 * busTiming.debounceMs);
    expect(calls).toEqual([EVERYTHING]);
  });

  test("replayed membership facts in a burst refetch once without side effects", async () => {
    const { calls, put, start } = await world();
    await start();
    for (let n = 0; n < 3; n++) await put(EventType.SessionProjectChanged, 1);
    await until(() => calls.length === 2, "membership burst");
    await sleep(3 * busTiming.debounceMs);
    expect(calls).toEqual([EVERYTHING, ids([keys.projects.all, keys.sessions.all, keys.tree.all, keys.issues.all])]);
  });
});

describe("resuming", () => {
  test("the first subscribe passes `after` the head, and a commit between the read and the subscribe is seen", async () => {
    const { demo, put } = await world();
    await put(EventType.SessionUpdated, 1);
    await put(EventType.SessionUpdated, 2);
    const subscribed: unknown[] = [];
    const seen: number[] = [];
    let committed = false;
    const spy = (client: AgentClient): AgentClient => {
      const events = Object.create(client.events) as AgentClient["events"];
      events.read = async (params) => {
        const answer = await client.events.read(params);
        if (!committed) {
          committed = true;
          await put(EventType.TurnEnded, 3);
        }
        return answer;
      };
      events.subscribe = (params, options) => {
        subscribed.push(params);
        const stream = client.events.subscribe(params, options);
        const next = stream.next.bind(stream);
        stream.next = async () => {
          const item = await next();
          if (item.done !== true) {
            seen.push((item.value as { seq: number }).seq);
          }
          return item;
        };
        return stream;
      };
      return { ...client, events } as AgentClient;
    };
    const calls: string[][] = [];
    stops.push(startBusInvalidation(spy(demo.client), (list) => calls.push(ids(list))));
    await until(() => seen.includes(3), "the commit made between the read and the subscribe");
    expect(subscribed).toEqual([expect.objectContaining({ after: "2" })]);
  });

  test("a gap looks at everything again", async () => {
    const { demo, calls, put, start } = await world({ retention: { maxEvents: 2 } });
    await start();
    demo.faults.dropConnections();
    for (let n = 1; n <= 6; n += 1) {
      await put(EventType.MemoryChanged, n);
    }
    await until(() => calls.length === 2, "the look after the gap");
    expect(calls[1]).toEqual(EVERYTHING);
  });
});

describe("a dropped connection", () => {
  test("what happened while it was down is refetched once, not twice and not lost", async () => {
    const { demo, calls, put, start } = await world();
    await start();
    demo.faults.dropConnections();
    await put(EventType.TurnEnded, 1);
    await until(() => calls.length === 2, "the refetch after the reconnect");
    await sleep(6 * busTiming.debounceMs);
    expect(calls.length).toBe(2);
    expect(calls[1]).toEqual(ids(INVALIDATES[EventType.TurnEnded]!));
    await put(EventType.ApprovalSettled, 2);
    await until(() => calls.length === 3, "the next event after the reconnect");
  });
});

describe("a host that is restarting", () => {
  const endpoint = { baseUrl: "http://127.0.0.1:2", token: "t" };
  async function swapWorld() {
    const w = await world();
    const swap = createSwapChannel(createEndpointRef({ baseUrl: "http://127.0.0.1:1", token: "t" }));
    const afters: unknown[] = [];
    const events = Object.create(w.demo.client.events) as AgentClient["events"];
    events.subscribe = (params, options) => {
      afters.push(params.after);
      return w.demo.client.events.subscribe(params, options);
    };
    const client = { ...w.demo.client, events } as AgentClient;
    stops.push(startBusInvalidation(client, (list) => w.calls.push(ids(list)), { swap }));
    await until(() => w.calls.length === 1, "the first look");
    await sleep(3 * busTiming.debounceMs);
    return { ...w, swap, afters };
  }

  test("the stream is not reopened until the new endpoint arrives, then it resumes after the last seq and looks at everything", async () => {
    const { demo, calls, put, swap, afters } = await swapWorld();
    await put(EventType.HostRestarting);
    await until(() => swap.pending(), "the swap marked pending");
    demo.faults.dropConnections();
    await put(EventType.MemoryChanged, 1);
    await sleep(8 * busTiming.firstPauseMs);
    expect(afters.length).toBe(1);
    const seen = Number(afters[0]);
    swap.provide(endpoint);
    await until(() => afters.length === 2, "the second subscribe");
    expect(Number(afters[1])).toBeGreaterThan(seen);
    await until(() => calls.length === 2, "the look after the swap");
    expect(calls[1]).toEqual(EVERYTHING);
    expect(swap.pending()).toBe(false);
  });

  test("a swap that never completes falls back to the usual retry", async () => {
    busTiming.swapWaitMs = 30;
    const { demo, put, swap, afters } = await swapWorld();
    await put(EventType.HostRestarting);
    await until(() => swap.pending(), "the swap marked pending");
    demo.faults.dropConnections();
    await until(() => afters.length === 2, "the retry after the wait timed out");
  });

  test("without a pending swap a dropped stream is retried at once, as before", async () => {
    const { demo, afters } = await swapWorld();
    demo.faults.dropConnections();
    await until(() => afters.length === 2, "the plain retry");
  });
});

describe("stopping", () => {
  test("after the stop an event invalidates nothing", async () => {
    const { calls, put, start } = await world();
    await start();
    stops.pop()!();
    await put(EventType.TurnEnded);
    await sleep(4 * busTiming.debounceMs);
    expect(calls.length).toBe(1);
  });

  test("stopping during the initial read never opens a late subscription", async () => {
    const { demo } = await world();
    let finish!: (value: Awaited<ReturnType<AgentClient["events"]["read"]>>) => void;
    const events = Object.create(demo.client.events) as AgentClient["events"];
    events.read = () => new Promise(resolve => { finish = resolve; });
    let subscriptions = 0;
    events.subscribe = (...args) => { subscriptions++; return demo.client.events.subscribe(...args); };
    const calls: string[][] = [];
    const stop = startBusInvalidation({ ...demo.client, events } as AgentClient, list => calls.push(ids(list)));
    await until(() => finish !== undefined, "the initial read");
    stop();
    finish({ head: 0, floor: 0, events: [] });
    await sleep(4 * busTiming.debounceMs);
    expect([subscriptions, calls.length]).toEqual([0, 0]);
  });

  test("SDK reconnect refreshes project and issue snapshots, and late callback after cleanup does nothing", async () => {
    const { demo } = await world();
    let reconnect!: () => void;
    const events = Object.create(demo.client.events) as AgentClient["events"];
    events.subscribe = (params, options) => {
      reconnect = () => options?.onReconnected?.({ head: null });
      return demo.client.events.subscribe(params, options);
    };
    const calls: string[][] = [];
    const stop = startBusInvalidation({ ...demo.client, events } as AgentClient, list => calls.push(ids(list)));
    stops.push(stop);
    await until(() => calls.length === 1, "initial snapshot");
    reconnect();
    await until(() => calls.length === 2, "reconnect snapshot");
    expect(calls[1]).toEqual(EVERYTHING);
    stop();
    reconnect();
    await sleep(4 * busTiming.debounceMs);
    expect(calls.length).toBe(2);
  });
});

describe("the topics the app subscribes to", () => {
  test("they stay within the 32 patterns the host takes, and a task folder event is inside one", () => {
    expect(new Set(TYPES).size).toBe(TYPES.length);
    expect(TYPES.length).toBeLessThanOrEqual(32);
    expect(TYPES).toContain("task_folder.**");
  });
});

test.each([
  EventType.TurnStarted,
  EventType.TurnEnded,
  EventType.TurnFailed,
  EventType.TurnCancelled,
  EventType.TurnWaiting,
  EventType.TurnQueueChanged,
  EventType.JobFinished,
  EventType.AssignmentFinished,
] as const)("%s never invalidates every sessions query, only the chat's own", (type) => {
  const mapped = ids(INVALIDATES[type]!);
  expect(mapped).not.toContain(JSON.stringify(keys.sessions.all));
  expect(mapped).toContain(JSON.stringify(["sessions", "queue"]));
  expect(mapped).toContain(JSON.stringify(["sessions", "get"]));
});

test("turn_changes.recorded reads the turn changes, the branch changes and the Git status and diff", () => {
  expect(ids(INVALIDATES[EventType.TurnChangesRecorded]!)).toEqual(ids([["sessions", "turn_changes"], ["sessions", "branch_changes"], ["git", "status"], ["git", "diff"]]));
});

test("git.working_tree_changed refreshes the Git status, diff, pull requests and history, never every session", () => {
  const mapped = ids(INVALIDATES[EventType.GitWorkingTreeChanged]!);
  expect(mapped).toEqual(ids([["git", "status"], ["git", "diff"], ["git", "pr"], ["git", "issues"], ["projects", "git_history"], ["sessions", "git_history"]]));
  expect(mapped).not.toContain(JSON.stringify(keys.sessions.all));
});

test("every EventType member is mapped in INVALIDATES or listed as no-UI", () => {
  for (const type of Object.values(EventType)) {
    const mapped = type in INVALIDATES;
    const noUi = NO_UI_EFFECT.includes(type);
    expect({ type, mapped: mapped || noUi }).toEqual({ type, mapped: true });
    expect({ type, both: mapped && noUi }).toEqual({ type, both: false });
  }
});

describe("the subscribed types follow the host's event_types", () => {
  const subscribed = async (eventTypes: readonly string[] | null): Promise<readonly string[]> => {
    const demo = createDemoBackend({ validate: true, eventTypes });
    let types: readonly string[] = [];
    const events = Object.create(demo.client.events) as AgentClient["events"];
    events.subscribe = (params, options) => {
      types = params.types ?? [];
      return demo.client.events.subscribe(params, options);
    };
    stops.push(startBusInvalidation({ ...demo.client, events } as AgentClient, () => undefined));
    await until(() => types.length > 0, "the subscribe");
    return types;
  };

  test("a host that lists no issue type is not subscribed to the issue group", async () => {
    const types = await subscribed([EventType.SessionCreated, EventType.HostRestarting]);
    expect(types.some((type) => type.startsWith("issue."))).toBe(false);
    expect(types).toContain("session.**");
  });

  test("a host that does not say subscribes to everything", async () => {
    expect(await subscribed(null)).toContain("issue.**");
  });
});

test("the bus owner starts the native halves at open with no action pending, and again after the stream is lost (guard of the native half plan)", async () => {
  const demo = createDemoBackend({ validate: true });
  const calls: string[] = [];
  const halves = { start: () => calls.push("start"), dockChanged: () => undefined, lost: () => calls.push("lost"), stop: async () => { calls.push("stop"); }, state: () => ({ phase: "idle" as const }) };
  const stop = startBusInvalidation(demo.client, () => undefined, { halves });
  try {
    await until(() => calls.includes("start"), "halves started at open");
    expect(calls[0]).toBe("start");
  } finally { stop(); }
  expect(calls).toContain("stop");
});

describe("forge events", () => {
  test("forge.pr_changed invalidates the PR queries and forge.issues_changed the issues queries", () => {
    expect(ids(invalidatesOf(EventType.ForgePrChanged))).toEqual(ids([keys.git.pr.all]));
    expect(ids(invalidatesOf(EventType.ForgeIssuesChanged))).toEqual(ids([keys.git.issues.all]));
  });

  test("the revision store keeps the highest revision seen and a lower one never lowers it", () => {
    resetRevisions();
    const key = forgeRevisionKey("github", "C:/repo", 7);
    expect(getRevision(key)).toBe(0);
    for (const [revision, held] of [[2, 2], [5, 5], [3, 5], [5, 5], [6, 6]] as const) {
      recordForgeEvent(EventType.ForgePrChanged, { provider: "github", repo: "C:/repo", number: 7, revision });
      expect(getRevision(key)).toBe(held);
    }
    recordForgeEvent(EventType.ForgeIssuesChanged, { provider: "github", repo: "C:/repo", number: 7, revision: 99 });
    expect(getRevision(key)).toBe(6);
  });
});

test.each([EventType.TurnStarted, EventType.TurnWaiting, EventType.TurnEnded] as const)("%s refreshes the waiting approvals and the attention tiers of a scoped session", (type) => {
  const scoped = invalidatesOf(type, { session_id: "s1" });
  expect(scoped).toContainEqual(keys.approvals.all);
  expect(scoped).toContainEqual(keys.sessions.attentionAll);
});

test.each([
  EventType.AssignmentStarted,
  EventType.AssignmentFinished,
  EventType.DelegateStarted,
  EventType.DelegateFinished,
])("assignment and legacy lifecycle fact %s refreshes subagents through the shared map", type => {
  expect(INVALIDATES[type]).toContainEqual(keys.subagents.all);
});
