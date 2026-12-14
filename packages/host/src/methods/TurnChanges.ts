/**
 * Turn changes (docs/specs/FREEHAND_ADOPTION_PLAN.md, F6b): what each turn changed in the session's working folder, its diff, and its undo.
 * The snapshots are `Snapshots.ts`: one at each turn's start (`<turn id>.base`) and one at its end (`<turn id>`). The host takes them in the
 * background from the turn events of its bus (`startTurnSnapshots`), so a turn never waits for one and a failure never fails a turn; the methods wait
 * for the snapshots of the session that are running first (`settled`). A session with no working folder, or a host with no `snapshotsDir`, answers `{ off }`.
 */

import { EventType } from "@agent-harness/event-bus";
import type { Bus, BusEvent } from "@agent-harness/event-bus";
import { AiErrorCode } from "@agent-harness/core";
import type { AiCaller } from "@agent-harness/core";
import { SessionAction, SessionConflict, SessionNotFound, loadSession } from "@agent-harness/sessions/services";

import type { IHost } from "../Host";
import { SnapshotOff, baseSnapshotId } from "../Snapshots";
import type { SnapshotChange, SnapshotFileDiff, SnapshotFileStat, SnapshotOffResult, SnapshotTurn, TurnSnapshots } from "../Snapshots";
import { publishHostEvent } from "./Changes";

/** What the methods need of the host. */
export type TurnChangesHost = Pick<IHost, "tenant" | "withEnv" | "bus"> & {
  readonly snapshots: TurnSnapshots | null;
  /** The folder the session's turns work in, or null when it has none (access is the caller's to check first). */
  snapshotFolder(sessionId: string): Promise<string | null>;
};

export type TurnChange = { readonly turnId: string; readonly files: readonly SnapshotFileStat[]; readonly added: number; readonly removed: number };
export type TurnChangesListOutput = { readonly turns: readonly TurnChange[] } | SnapshotOffResult;
export type TurnChangesDiffOutput = { readonly turnId: string; readonly files: readonly SnapshotFileDiff[] } | SnapshotOffResult;
export type TurnChangesUndoOutput = { readonly undone: readonly SnapshotChange[] } | SnapshotOffResult;

export type TurnChangesInput = { readonly caller: AiCaller; readonly sessionId: string };
export type TurnChangesDiffInput = TurnChangesInput & { readonly turnId: string; readonly path?: string | undefined };
export type TurnChangesUndoInput = TurnChangesInput & {
  readonly turnId: string;
  /** Undo this turn and every turn after it (default: this turn only). */
  readonly after?: boolean | undefined;
};

const str = (value: unknown): string => (typeof value === "string" ? value : "");

const sum = (files: readonly SnapshotFileStat[], key: "added" | "removed"): number => files.reduce((total, file) => total + (file[key] ?? 0), 0);

/** The snapshots of the session, once the access is checked (`action`); an `off` answer when there is nothing to read. */
async function open(host: TurnChangesHost, caller: AiCaller, sessionId: string, action: SessionAction): Promise<{ readonly snapshots: TurnSnapshots; readonly turns: SnapshotTurn[] } | SnapshotOffResult> {
  await host.withEnv(async (env) => await loadSession(env, sessionId, caller, { action }));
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
  const out: TurnChange[] = [];
  for (const turn of opened.turns.filter((one) => one.ended)) {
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
  endedTurn(opened.turns, input.turnId);
  const diff = await opened.snapshots.diff(input.sessionId, baseSnapshotId(input.turnId), input.turnId, input.path);
  return "off" in diff ? diff : { turnId: input.turnId, files: diff.files };
}

export async function turnChangesUndo(host: TurnChangesHost, input: TurnChangesUndoInput): Promise<TurnChangesUndoOutput> {
  // an undo is a write: it needs the right to run the session
  const opened = await open(host, input.caller, input.sessionId, SessionAction.Run);
  if ("off" in opened) {
    return opened;
  }
  const first = endedTurn(opened.turns, input.turnId);
  const range = input.after === true ? opened.turns.slice(first) : [opened.turns[first] as SnapshotTurn];
  const last = range[range.length - 1] as SnapshotTurn;
  if (range.some((turn) => !turn.ended)) {
    throw new SessionConflict(AiErrorCode.TurnChangesConflict, "a turn after this one is still running: undo when it has ended", { conflicts: [], overlap: [] });
  }
  const done = await opened.snapshots.restore(input.sessionId, baseSnapshotId(input.turnId), last.turnId);
  if ("off" in done) {
    return done;
  }
  if ("conflicts" in done) {
    throw new SessionConflict(
      AiErrorCode.TurnChangesConflict,
      done.overlap.length > 0 ? "another session works in the same folder: nothing was undone" : `${done.conflicts.length} file(s) changed since the turn ended: nothing was undone`,
      { conflicts: done.conflicts, overlap: done.overlap },
    );
  }
  // the audit record of the write
  await publishHostEvent(host, EventType.TurnChangesUndone, input.sessionId, {
    session_id: input.sessionId,
    turn_id: input.turnId,
    after: input.after === true,
    files: done.undone.length,
    caller: input.caller.id,
  });
  return { undone: done.undone };
}

/** One turn event: the start snapshot (once per turn), or the end snapshot followed by the announcement of what the turn changed. */
async function onTurnEvent(host: TurnChangesHost, snapshots: TurnSnapshots, event: BusEvent): Promise<void> {
  const sessionId = str(event.data["session_id"]);
  const turnId = str(event.data["turn_id"]);
  if (sessionId === "" || turnId === "") {
    return;
  }
  const folder = await host.snapshotFolder(sessionId);
  if (event.type === EventType.TurnStarted) {
    // a turn that goes on after a wait announces its start again: the first state is the base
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

/**
 * Follows the turns of `bus` (live) and takes their snapshots in the background; returns the stop (it waits for the snapshots being taken). A snapshot that fails is dropped: the turn is not told.
 * A turn that failed or was cancelled still changed files, so its end is recorded too.
 */
export function startTurnSnapshots(host: TurnChangesHost, bus: Bus): () => Promise<void> {
  const snapshots = host.snapshots;
  if (snapshots === null) {
    return async () => undefined;
  }
  const running = new Set<Promise<void>>();
  const stop = new AbortController();
  const topics = [EventType.TurnStarted, EventType.TurnEnded, EventType.TurnFailed, EventType.TurnCancelled];
  void (async () => {
    for await (const item of bus.subscribe(topics, { signal: stop.signal })) {
      if (!("kind" in item && item.kind === "gap")) {
        const work = onTurnEvent(host, snapshots, item as BusEvent).catch(() => undefined);
        running.add(work);
        void work.finally(() => running.delete(work));
      }
    }
  })().catch(() => undefined);
  return async () => {
    stop.abort();
    await Promise.allSettled([...running]);
  };
}
