import type { DemoSession, DemoTurn } from "./Backend";

// What the parts of the demo world share: the clock, the id counter, and the sessions and turns the main file keeps. A part (files, memory,
// admin, traces, the session tree) is a function of this that returns the methods it scripts.

export type DemoContext = {
  /** Whether the demo caller is an operator (`config.doctor`, settings writes, memory admin). The tests turn it off to see a refusal. */
  readonly operator: boolean;
  /** What the settings of a session say about labels (`operations.memory.options.labels.mode`); set by the admin part, which keeps the settings. */
  labelsMode?: (sessionId: string) => string;
  /** Binds a new session to a project (`sessions.create` with `project`, and `workspace`); refuses an unknown project. Set by the projects part. */
  bindSession?: (sessionId: string, project: string | undefined, workspace: string | undefined) => void;
  /** The ids of the sessions bound to a project (the `project_id` filter of `sessions.list`). Set by the projects part. */
  sessionsOfProject?: (projectId: string) => ReadonlySet<string>;
  /** Whether a session is bound to any project (the `no_project` filter of `sessions.list`). Set by the projects part. */
  isProjectBound?: (sessionId: string) => boolean;
  /** The task folder a session is bound to (its repos are null when the folder is gone), or undefined when it is bound to none. Set by the projects part. */
  taskFolderOf?: (sessionId: string) => { name: string; repos: { name: string; path: string; branch: string | null }[] | null } | undefined;
  /** The git repos a session works in (a task folder's repos, else the project's repos), by folder path, with the branch each is on (null: detached); empty for a session with none. Set by the projects part. */
  gitReposOf?: (sessionId: string) => { name: string; path: string; branch: string | null; workspace: string | null }[];
  /** Puts a repo of a session on a branch (the demo's `git switch`); tells the views, as the host does. Set by the projects part. */
  setGitBranch?: (sessionId: string, path: string, branch: string) => void;
  /** The git repos of a project (or one of its task folders), by folder path, with the branch each is on; throws `project_not_found` or `worktree_not_found`. Set by the projects part. */
  projectGitReposOf?: (projectId: string, workspace?: string) => { name: string; path: string; branch: string | null; workspace: string | null }[];
  /** Puts a repo of a project (or one of its task folders) on a branch. Set by the projects part. */
  setProjectGitBranch?: (projectId: string, workspace: string | undefined, path: string, branch: string) => void;
  /** Throws `task_folder_missing` when a session is bound to a task folder that is gone (a turn never falls back to the project root). Set by the projects part. */
  assertTaskFolder?: (sessionId: string) => void;
  /** Publishes an event on the demo bus (the parts that change the world tell the views, as the host does). */
  publish?: (type: string, subject: string | null, data: Record<string, unknown>) => void;
  readonly delayMs: number;
  nextId(prefix: string): string;
  now(): string;
  readonly sessions: Map<string, DemoSession>;
  readonly turns: Map<string, DemoTurn>;
  sessionOf(id: string): DemoSession;
  sessionView(session: DemoSession): Record<string, unknown>;
  /** The turns of one timeline, oldest first. */
  timelineTurns(sessionId: string, timelineId: string): DemoTurn[];
};

/** Money as the protocol spells it: a decimal string with no trailing zeros. */
export const money = (value: number): string => String(Number(value.toFixed(6)));
