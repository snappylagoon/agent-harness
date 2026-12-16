/**
 * Undo of a session in a task folder (docs/CHANGES.md): the files of a turn (or of it and every later turn) go back to the state of the
 * checkpoint before the turn, in every repo worktree, with `plugin-projects/CheckpointRestore`. All or nothing: every repo is checked first,
 * and nothing is written when one repo has a file that changed since the turn ended.
 *
 * An undo is one run of this machine:
 *
 * | state   | event          | next    |
 * |---------|----------------|---------|
 * | asked   | no_task_folder | refused |
 * | asked   | later_running  | refused |
 * | asked   | conflicts      | refused |
 * | asked   | clean          | checked |
 * | checked | written        | written |
 * | checked | conflicts      | refused |
 */

import { basename } from "node:path";

import { AiErrorCode } from "@agent-harness/core";
import type { AiCaller } from "@agent-harness/core";
import { restoreFromCheckpoint } from "@agent-harness/plugin-projects";
import type { GitRunner } from "@agent-harness/plugin-projects";
import { sessionTurnStateTerminal } from "@agent-harness/sessions";
import { SessionConflict, SessionNotFound } from "@agent-harness/sessions/services";

import type { IHost } from "../Host";
import type { SnapshotChange, SnapshotStatus } from "../Snapshots";
import { endedPairs, repoLabelledPath } from "./TurnCheckpoints";

export const RestoreState = {
  Asked: "asked",
  Checked: "checked",
  Written: "written",
  Refused: "refused",
} as const;
export type RestoreState = (typeof RestoreState)[keyof typeof RestoreState];

export const RestoreEvent = {
  NoTaskFolder: "no_task_folder",
  LaterRunning: "later_running",
  Conflicts: "conflicts",
  Clean: "clean",
  Written: "written",
} as const;
export type RestoreEvent = (typeof RestoreEvent)[keyof typeof RestoreEvent];

const TRANSITIONS: Readonly<Record<RestoreState, Readonly<Partial<Record<RestoreEvent, RestoreState>>>>> = {
  [RestoreState.Asked]: {
    [RestoreEvent.NoTaskFolder]: RestoreState.Refused,
    [RestoreEvent.LaterRunning]: RestoreState.Refused,
    [RestoreEvent.Conflicts]: RestoreState.Refused,
    [RestoreEvent.Clean]: RestoreState.Checked,
  },
  [RestoreState.Checked]: {
    [RestoreEvent.Written]: RestoreState.Written,
    [RestoreEvent.Conflicts]: RestoreState.Refused,
  },
  [RestoreState.Written]: {},
  [RestoreState.Refused]: {},
};

/** The next state of an undo; an event that is not legal in the state is a bug of the caller. */
export function restoreNext(state: RestoreState, event: RestoreEvent): RestoreState {
  const next = TRANSITIONS[state][event];
  if (next === undefined) {
    throw new Error(`undo: event ${event} is not legal in state ${state}`);
  }
  return next;
}

export type TurnRestoreHost = Pick<IHost, "listTurns">;

export type TurnRestoreInput = {
  readonly caller: AiCaller;
  readonly sessionId: string;
  readonly turnId: string;
  readonly after: boolean;
  /** The repo worktrees of the session; empty when it is not in a task folder. */
  readonly repos: readonly string[];
  readonly run?: GitRunner | undefined;
};

const STATUS: Record<string, SnapshotStatus> = { added: "added", modified: "modified", deleted: "deleted" };

const conflict = (message: string, conflicts: readonly string[]): SessionConflict => new SessionConflict(AiErrorCode.TurnChangesConflict, message, { conflicts, overlap: [] });

/** The repos that have the turn, each with the checkpoint to restore from and the one the turn (or the last turn of the range) ended at. */
function plansOf(input: TurnRestoreInput): { readonly repo: string; readonly from: string; readonly to: string }[] {
  const plans: { repo: string; from: string; to: string }[] = [];
  for (const repo of input.repos) {
    const pairs = endedPairs(repo, input.sessionId, input.run === undefined ? {} : { run: input.run });
    const first = pairs.findIndex((pair) => pair.turnId === input.turnId);
    if (first >= 0) {
      const last = input.after ? pairs[pairs.length - 1]! : pairs[first]!;
      plans.push({ repo, from: pairs[first]!.from.ref, to: last.to.ref });
    }
  }
  return plans;
}

/** True when a turn of the session has not ended (a turn that waits for a person has not ended). */
async function laterRunning(host: TurnRestoreHost, input: TurnRestoreInput): Promise<boolean> {
  const listed = await host.listTurns({ caller: input.caller, sessionId: input.sessionId });
  return listed.items.some((turn) => !sessionTurnStateTerminal(turn.state));
}

/**
 * Puts the files of the turn back in every repo. The access is the caller's to check first. Throws `task_folder_required` (no repos),
 * `turn_not_found`, or `turn_changes_conflict` (a turn is running, or a file changed since); nothing is written then.
 */
export async function restoreTurns(host: TurnRestoreHost, input: TurnRestoreInput): Promise<readonly SnapshotChange[]> {
  let state: RestoreState = RestoreState.Asked;
  if (input.repos.length === 0) {
    state = restoreNext(state, RestoreEvent.NoTaskFolder);
    throw new SessionConflict(AiErrorCode.TaskFolderRequired, "this session is not in a task folder: there is nothing to restore from", {});
  }
  if (await laterRunning(host, input)) {
    state = restoreNext(state, RestoreEvent.LaterRunning);
    throw conflict("a turn after this one is still running: undo when it has ended", []);
  }
  const plans = plansOf(input);
  if (plans.length === 0) {
    throw new SessionNotFound("turn_not_found", `no changes recorded for turn ${input.turnId}`);
  }
  const options = (plan: { repo: string; from: string; to: string }) => ({ ...plan, ...(input.run === undefined ? {} : { run: input.run }) });
  // check every repo before one is written
  const found: string[] = [];
  for (const plan of plans) {
    const checked = restoreFromCheckpoint({ ...options(plan), dryRun: true });
    if ("conflicts" in checked) {
      found.push(...checked.conflicts.map((path) => repoLabelledPath(input.repos, plan.repo, path)));
    }
  }
  state = restoreNext(state, found.length > 0 ? RestoreEvent.Conflicts : RestoreEvent.Clean);
  if (state === RestoreState.Refused) {
    throw conflict(`${found.length} file(s) changed since the turn ended: nothing was undone`, found);
  }
  const undone: SnapshotChange[] = [];
  for (const plan of plans) {
    const done = restoreFromCheckpoint(options(plan));
    if ("conflicts" in done) {
      state = restoreNext(state, RestoreEvent.Conflicts);
      throw conflict(`${done.conflicts.length} file(s) changed in ${basename(plan.repo)} while the undo ran`, done.conflicts.map((path) => repoLabelledPath(input.repos, plan.repo, path)));
    }
    undone.push(...done.restored.map((file) => ({ path: repoLabelledPath(input.repos, plan.repo, file.path), status: STATUS[file.status] ?? "modified" })));
  }
  state = restoreNext(state, RestoreEvent.Written);
  return undone;
}
