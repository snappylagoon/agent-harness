
import { EventType } from "@agent-harness/event-bus";
import type { Bus, BusEvent } from "@agent-harness/event-bus";
import type { AiCaller } from "@agent-harness/core";
import { GitPriority, runGitAsync, withPriority } from "@agent-harness/plugin-projects";
import { SessionAction, SessionNotFound, loadSession } from "@agent-harness/sessions/services";

import type { IHost } from "../Host";
import { SnapshotOff, baseSnapshotId } from "../Snapshots";
import type { SnapshotChange, SnapshotFileDiff, SnapshotFileStat, SnapshotOffResult, SnapshotTurn, TurnSnapshots } from "../Snapshots";
import { publishHostEvent } from "./Changes";
import { CheckpointStats, checkpointTurnEnd, checkpointTurnStart, taskFolderRepos, trackedRepos, turnChangesFromRefs, turnDiffFromRefs } from "./TurnCheckpoints";
import type { TurnCheckpointHost } from "./TurnCheckpoints";
import { restoreTurns } from "./TurnRestore";

export type TurnChangesHost = Pick<IHost, "tenant" | "withEnv" | "bus" | "listTurns"> & TurnCheckpointHost & {
  readonly snapshots: TurnSnapshots | null;
  snapshotFolder(sessionId: string): Promise<string | null>;
};

export type TurnChange = { readonly turnId: string; readonly files: readonly SnapshotFileStat[]; readonly added: number; readonly removed: number };
export type TurnChangesListOutput = { readonly turns: readonly TurnChange[] } | SnapshotOffResult;
export type TurnChangesDiffOutput = { readonly turnId: string; readonly files: readonly SnapshotFileDiff[] } | SnapshotOffResult;
export type TurnChangesUndoOutput = { readonly undone: readonly SnapshotChange[] };

export type TurnChangesInput = { readonly caller: AiCaller; readonly sessionId: string; readonly turnIds?: readonly string[] | undefined };
export type TurnChangesDiffInput = TurnChangesInput & { readonly turnId: string; readonly path?: string | undefined };
export type TurnChangesUndoInput = TurnChangesInput & {
  readonly turnId: string;
  readonly after?: boolean | undefined;
};

const str = (value: unknown): string => (typeof value === "string" ? value : "");

const sum = (files: readonly SnapshotFileStat[], key: "added" | "removed"): number => files.reduce((total, file) => total + (file[key] ?? 0), 0);

class History {
  readonly writes = new Map<string, Promise<void>>();
  readonly recording = new Map<string, string>();
  readonly reads = new Map<string, { sessionId: string; omit: Set<string>; read: Promise<TurnChange[]> }>();
  readonly stats = new CheckpointStats();
}

const histories = new WeakMap<TurnChangesHost, History>();

function historyOf(host: TurnChangesHost): History {
  const existing = histories.get(host);
  if (existing) return existing;
  const history = new History();
  histories.set(host, history);
  return history;
}

function readHistory(host: TurnChangesHost, repos: readonly string[], sessionId: string, turnIds?: ReadonlySet<string>): Promise<TurnChange[]> {
  const history = historyOf(host);
  const key = JSON.stringify([host.tenant, sessionId, repos, turnIds && [...turnIds]]);
  const existing = history.reads.get(key);
  if (existing) return existing.read;
  // A reader may span multiple repo writes. Only publish a turn after its last repo settles.
  const current = history.recording.get(sessionId);
  const omit = new Set(current === undefined ? [] : [current]);
  const read = turnChangesFromRefs(repos, sessionId, {
    turnIds, cache: history.stats, run: withPriority(runGitAsync, GitPriority.Interactive),
  }).then(turns => turns.filter(turn => !omit.has(turn.turnId)));
  history.reads.set(key, { sessionId, read, omit });
  const release = () => {
    if (history.reads.get(key)?.read === read) history.reads.delete(key);
  };
  void read.then(release, release);
  return read;
}

async function open(host: TurnChangesHost, caller: AiCaller, sessionId: string, action: SessionAction): Promise<{ readonly snapshots: TurnSnapshots; readonly turns: SnapshotTurn[] } | { readonly repos: readonly string[] } | SnapshotOffResult> {
  await host.withEnv(async (env) => await loadSession(env, sessionId, caller, { action }));
  const { repos } = await trackedRepos(host, sessionId);
  if (repos.length > 0) {
    return { repos };
  }
  if (host.snapshots === null) {
    return { off: SnapshotOff.Disabled };
  }
  if ((await host.snapshotFolder(sessionId)) === null) {
    return { off: SnapshotOff.NoFolder };
  }
  await host.snapshots.settled(sessionId);
  const turns = await host.snapshots.turns(sessionId);
  return "off" in turns ? turns : { snapshots: host.snapshots, turns };
}

export async function turnChangesList(host: TurnChangesHost, input: TurnChangesInput): Promise<TurnChangesListOutput> {
  const opened = await open(host, input.caller, input.sessionId, SessionAction.View);
  if ("off" in opened) {
    return opened;
  }
  const selected = input.turnIds && new Set(input.turnIds);
  if ("repos" in opened) {
    return { turns: await readHistory(host, opened.repos, input.sessionId, selected) };
  }
  const out: TurnChange[] = [];
  for (const turn of opened.turns.filter((one) => one.ended && (!selected || selected.has(one.turnId)))) {
    const stat = await opened.snapshots.stat(input.sessionId, baseSnapshotId(turn.turnId), turn.turnId);
    if ("off" in stat) {
      return stat;
    }
    out.push({ turnId: turn.turnId, files: stat.files, added: sum(stat.files, "added"), removed: sum(stat.files, "removed") });
  }
  return { turns: out };
}

function endedTurn(turns: readonly SnapshotTurn[], turnId: string): number {
  const index = turns.findIndex((turn) => turn.turnId === turnId && turn.ended);
  if (index < 0) {
    throw new SessionNotFound("turn_not_found", `no changes recorded for turn ${turnId}`);
  }
  return index;
}

export async function turnChangesDiff(host: TurnChangesHost, input: TurnChangesDiffInput): Promise<TurnChangesDiffOutput> {
  const opened = await open(host, input.caller, input.sessionId, SessionAction.View);
  if ("off" in opened) {
    return opened;
  }
  if ("repos" in opened) {
    await historyOf(host).writes.get(input.sessionId);
    const files = await turnDiffFromRefs(opened.repos, input.sessionId, input.turnId, input.path);
    if (files === null) {
      throw new SessionNotFound("turn_not_found", `no changes recorded for turn ${input.turnId}`);
    }
    return { turnId: input.turnId, files };
  }
  endedTurn(opened.turns, input.turnId);
  const diff = await opened.snapshots.diff(input.sessionId, baseSnapshotId(input.turnId), input.turnId, input.path);
  return "off" in diff ? diff : { turnId: input.turnId, files: diff.files };
}

export async function turnChangesUndo(host: TurnChangesHost, input: TurnChangesUndoInput): Promise<TurnChangesUndoOutput> {
  await host.withEnv(async (env) => await loadSession(env, input.sessionId, input.caller, { action: SessionAction.Run }));
  const history = historyOf(host);
  await Promise.allSettled([...history.writes.values()]);
  const undone = await restoreTurns(host, { caller: input.caller, sessionId: input.sessionId, turnId: input.turnId, after: input.after === true, repos: await taskFolderRepos(host, input.sessionId) });
  history.reads.clear();
  await publishHostEvent(host, EventType.TurnChangesUndone, input.sessionId, {
    session_id: input.sessionId,
    turn_id: input.turnId,
    after: input.after === true,
    files: undone.length,
    caller: input.caller.id,
  });
  return { undone };
}

async function onTurnEvent(host: TurnChangesHost, snapshots: TurnSnapshots | null, event: BusEvent): Promise<void> {
  const sessionId = str(event.data["session_id"]);
  const turnId = str(event.data["turn_id"]);
  if (sessionId === "" || turnId === "") {
    return;
  }
  const { repos, mode } = await trackedRepos(host, sessionId);
  if (repos.length > 0) {
    if (event.type === EventType.TurnStarted) {
      await checkpointTurnStart(repos, sessionId, turnId, {}, mode);
      return;
    }
    const history = historyOf(host);
    history.recording.set(sessionId, turnId);
    for (const reader of history.reads.values()) if (reader.sessionId === sessionId) reader.omit.add(turnId);
    let files: number | null;
    try {
      files = await checkpointTurnEnd(repos, sessionId, turnId, { cache: history.stats });
    } finally {
      history.recording.delete(sessionId);
      for (const [key, reader] of history.reads) if (reader.sessionId === sessionId) history.reads.delete(key);
    }
    if (files !== null) {
      await publishHostEvent(host, EventType.TurnChangesRecorded, sessionId, { session_id: sessionId, turn_id: turnId, files });
    }
    return;
  }
  if (snapshots === null) {
    return;
  }
  const folder = await host.snapshotFolder(sessionId);
  if (event.type === EventType.TurnStarted) {
    if (!(await snapshots.list(sessionId)).includes(baseSnapshotId(turnId))) {
      await snapshots.checkpoint(sessionId, folder, baseSnapshotId(turnId));
    }
    return;
  }
  const taken = await snapshots.checkpoint(sessionId, folder, turnId);
  if ("off" in taken) {
    return;
  }
  const stat = await snapshots.stat(sessionId, baseSnapshotId(turnId), turnId);
  if (!("off" in stat)) {
    await publishHostEvent(host, EventType.TurnChangesRecorded, sessionId, { session_id: sessionId, turn_id: turnId, files: stat.files.length });
  }
}

export async function startTurnSnapshots(host: TurnChangesHost, bus: Bus): Promise<() => Promise<void>> {
  // Pin the cursor before reporting readiness. An asynchronous head read
  // inside subscribe can otherwise include the first newly published start.
  const after = await bus.head();
  const snapshots = host.snapshots;
  const running = new Set<Promise<void>>();
  const stop = new AbortController();
  const topics = [EventType.TurnStarted, EventType.TurnEnded, EventType.TurnFailed, EventType.TurnCancelled];
  void (async () => {
    for await (const item of bus.subscribe(topics, { after, signal: stop.signal })) {
      if (!("kind" in item && item.kind === "gap")) {
        const event = item as BusEvent;
        const sessionId = str(event.data["session_id"]);
        const history = historyOf(host);
        const previous = history.writes.get(sessionId) ?? Promise.resolve();
        const work = previous.then(async () => {
          await onTurnEvent(host, snapshots, event);
        }).catch(() => undefined);
        running.add(work);
        history.writes.set(sessionId, work);
        void work.finally(() => {
          running.delete(work);
          if (history.writes.get(sessionId) === work) history.writes.delete(sessionId);
        });
      }
    }
  })().catch(() => undefined);
  return async () => {
    stop.abort();
    await Promise.allSettled([...running]);
  };
}
