import type { AgentClient } from "@agent-harness/client-sdk";

/** The setup of one repo in the `projects.workspaces.create` result, as the wire types it. */
type CreatedSetup = Awaited<ReturnType<AgentClient["projects"]["workspaces"]["create"]>>["repos"][number]["setup"];

/** The parts of the `projects.workspaces.create` result the setup plan reads. */
export interface CreatedRepoLike {
  readonly name: string;
  readonly path: string;
  readonly mode: string;
  readonly created: boolean;
  readonly setup: CreatedSetup;
}
export interface CreatedLike {
  readonly repos: readonly CreatedRepoLike[];
}

export const SetupState = {
  None: "none",
  Approved: "approved",
  NeedsApproval: "needs_approval",
  Refused: "refused",
} as const;
export type SetupState = (typeof SetupState)[keyof typeof SetupState];

const WORKTREE_MODE = "worktree";

export interface SetupRun {
  readonly repo: string;
  readonly cwd: string;
  readonly command: string;
  /** Null until the host approved the command (needs_approval and ticked). */
  readonly hash: string | null;
}

/** `approve`: repos to send to `projects.workspaces.setup_approve` first. `run`: every command to type in a terminal pane (the approve ones join after their approval). */
export interface SetupPlan {
  readonly approve: readonly { readonly repo: string; readonly command: string }[];
  readonly run: readonly SetupRun[];
}

/** What runs after a create: only a worktree made in this call, whose command is approved, or needs approval and the person ticked Approve. */
export function setupRuns(created: CreatedLike, approved: boolean): SetupPlan {
  const approve: { repo: string; command: string }[] = [];
  const run: SetupRun[] = [];
  for (const repo of created.repos) {
    if (!repo.created || repo.mode !== WORKTREE_MODE || repo.setup.command === null) continue;
    const { state, command, hash } = repo.setup;
    if (state === SetupState.Approved) run.push({ repo: repo.name, cwd: repo.path, command, hash });
    else if (state === SetupState.NeedsApproval && approved) {
      approve.push({ repo: repo.name, command });
      run.push({ repo: repo.name, cwd: repo.path, command, hash: null });
    }
  }
  return { approve, run };
}

export const SetupOutcome = {
  Ran: "ran",
  NotApproved: "not_approved",
  Refused: "refused",
  None: "none",
} as const;
export type SetupOutcome = (typeof SetupOutcome)[keyof typeof SetupOutcome];

export interface SetupResultLine {
  readonly repo: string;
  readonly outcome: SetupOutcome;
  readonly text: string;
}

/** One line per repo that asked for a setup, for the dialog result. A repo with no setup has no line. `started` holds the repo names whose command was typed in a pane. */
export function setupResultLine(created: CreatedLike, started: readonly string[]): SetupResultLine[] {
  const lines: SetupResultLine[] = [];
  for (const repo of created.repos) {
    const { state } = repo.setup;
    if (state === SetupState.None) continue;
    if (started.includes(repo.name)) lines.push({ repo: repo.name, outcome: SetupOutcome.Ran, text: `${repo.name}: setup started in a terminal` });
    else if (state === SetupState.Refused) lines.push({ repo: repo.name, outcome: SetupOutcome.Refused, text: `${repo.name}: setup refused (empty command, or this host cannot store approvals)` });
    else lines.push({ repo: repo.name, outcome: SetupOutcome.NotApproved, text: `${repo.name}: setup not run, it is not approved` });
  }
  return lines;
}
