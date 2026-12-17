import { AiErrorCode, ProjectRepoKind } from "@agent-harness/core";
import type { AiCaller } from "@agent-harness/core";
import { EventType } from "@agent-harness/event-bus";
import type { Bus, BusEvent } from "@agent-harness/event-bus";
import { runGitAsync } from "@agent-harness/plugin-projects";
import type { GitRunnerLike } from "@agent-harness/plugin-projects";
import { StatusFreshness, TaskFolderPhase } from "@agent-harness/protocol";
import { SessionNotFound, workspaceFolderName } from "@agent-harness/sessions/services";
import type { WorkspaceCreated, WorkspaceState } from "@agent-harness/sessions/services";

import { RefreshReason, resolveGitDirs, TaskFolderStatusWatcher } from "../taskfolders";
import type { IWatchedRepo, TaskFolderStatus } from "../taskfolders";
import type { IHost } from "../Host";
import { publishHostEvent } from "./Changes";

/** The host methods the status service calls. */
export type StatusServiceHost = Pick<IHost, "tenant" | "bus" | "listProjectWorkspaces">;

/** What the status service needs of the host. */
export interface IStatusHost {
  readonly tenant: string;
  bus(): Promise<Bus>;
  /** The task folders of a project, as `projects.workspaces.list` reads them. */
  listWorkspaces(input: { readonly caller: AiCaller; readonly projectId: string }): Promise<readonly WorkspaceState[]>;
}

export interface IStatusServiceOptions {
  readonly watcher?: TaskFolderStatusWatcher;
  readonly git?: GitRunnerLike;
}

export interface IStatusQuery {
  readonly caller: AiCaller;
  readonly projectId: string;
  readonly name?: string | undefined;
  readonly refresh?: boolean | undefined;
}

/** What `projects.workspaces.status` answers for one task folder; a repo is named as in the project. */
export interface WorkspaceStatusView {
  readonly name: string;
  readonly phase: TaskFolderStatus["phase"];
  readonly freshness: StatusFreshness;
  readonly repos: readonly {
    readonly name: string;
    readonly branch: string | null;
    readonly headId: string | null;
    readonly dirtyCount: number;
    readonly ahead: number | null;
    readonly behind: number | null;
    readonly base: string | null;
  }[];
}

interface Tracked {
  readonly signature: string;
  readonly sessions: readonly string[];
  /** Repo path to the repo's name in the project. */
  readonly names: ReadonlyMap<string, string>;
}

const keyOf = (projectId: string, name: string): string => `${projectId}\0${name}`;

/**
 * Keeps the git status of the task folders that were asked for, and announces a change with `task_folder.changed` (docs/PROJECTS.md).
 * One watcher serves the host. The triggers: the watcher, `refresh`, the end of a turn of a session bound to a folder, and the host's own
 * writes (`created` and `removed`). The first read of a folder only sets the baseline: it announces nothing.
 */
export class TaskFolderStatusService {
  private readonly watcher: TaskFolderStatusWatcher;
  private readonly git: GitRunnerLike;
  private readonly tracked = new Map<string, Tracked>();
  /** The git dirs of a repo path, asked once (an in-flight ask is shared; a failed ask is forgotten). */
  private readonly gitDirs = new Map<string, Promise<{ gitDir: string; commonDir: string }>>();
  /** A track in progress, so a second caller for the same folder waits for it. */
  private readonly tracking = new Map<string, Promise<void>>();
  /** The first read of a folder in progress, shared by every caller that asks meanwhile. */
  private readonly priming_ = new Map<string, Promise<TaskFolderStatus | null>>();
  private readonly priming = new Set<string>();
  private readonly stop = new AbortController();
  private listening: Promise<void> | null = null;

  constructor(private readonly host: IStatusHost, options: IStatusServiceOptions = {}) {
    this.git = options.git ?? runGitAsync;
    this.watcher = options.watcher ?? new TaskFolderStatusWatcher({ git: this.git });
    this.watcher.onChange((change) => void this.announce(change.status));
  }

  /** The status of one task folder or of all of them. Without `refresh` a known snapshot is answered as it is (freshness cached). */
  async status(query: IStatusQuery): Promise<WorkspaceStatusView[]> {
    this.listen();
    if (query.name !== undefined) workspaceFolderName(query.name);
    const states = await this.host.listWorkspaces({ caller: query.caller, projectId: query.projectId });
    const chosen = query.name === undefined ? states : states.filter((state) => state.name === query.name);
    if (query.name !== undefined && chosen.length === 0) {
      throw new SessionNotFound(AiErrorCode.WorktreeNotFound, `no task folder '${query.name}' in this project`);
    }
    // the folders are read together (the git limiter bounds the processes); the answer keeps the list order
    const views = await Promise.all(chosen.map(async (state) => {
      await this.track(query.projectId, state);
      const key = keyOf(query.projectId, state.name);
      let snapshot = this.watcher.snapshot(query.projectId, state.name);
      if (snapshot === null) {
        snapshot = await this.prime(query.projectId, state.name, key);
      } else if (query.refresh === true) {
        snapshot = await this.watcher.refresh(query.projectId, state.name, RefreshReason.Focus);
      } else {
        snapshot = { ...snapshot, freshness: StatusFreshness.Cached };
      }
      return snapshot === null ? null : this.viewOf(snapshot);
    }));
    return views.filter((view): view is WorkspaceStatusView => view !== null);
  }

  /** The first read of a folder: one read is shared by all callers that ask while it runs. It announces nothing (baseline). */
  private prime(projectId: string, name: string, key: string): Promise<TaskFolderStatus | null> {
    const running = this.priming_.get(key);
    if (running !== undefined) return running;
    this.priming.add(key);
    const read = this.watcher.refresh(projectId, name, RefreshReason.Manual).finally(() => {
      this.priming.delete(key);
      this.priming_.delete(key);
    });
    this.priming_.set(key, read);
    return read;
  }

  /** A task folder was made by the host: watch it, and read it once the write has settled. */
  created(projectId: string, made: WorkspaceCreated): void {
    this.listen();
    const repos = made.repos.filter((repo) => repo.mode === "worktree").map((repo) => ({ name: repo.name, path: repo.path }));
    void this.trackRepos(projectId, made.name, TaskFolderPhase.Ready, repos, []).then(() => this.watcher.suppress(projectId, made.name));
  }

  /** A task folder was removed by the host: stop watching it. */
  removed(projectId: string, name: string): void {
    this.watcher.untrack(projectId, name);
    this.tracked.delete(keyOf(projectId, name));
    this.tracking.delete(keyOf(projectId, name));
  }

  dispose(): void {
    this.stop.abort();
    this.watcher.dispose();
    this.tracked.clear();
  }

  private async track(projectId: string, state: WorkspaceState): Promise<void> {
    const repos = state.repos.filter((repo) => repo.kind === ProjectRepoKind.Git && repo.present && repo.branch !== null).map((repo) => ({ name: repo.name, path: repo.path }));
    await this.trackRepos(projectId, state.name, state.phase, repos, state.sessions);
  }

  private dirsOf(path: string): Promise<{ gitDir: string; commonDir: string }> {
    let known = this.gitDirs.get(path);
    if (known === undefined) {
      known = resolveGitDirs(path, this.git);
      this.gitDirs.set(path, known);
      known.catch(() => this.gitDirs.delete(path));
    }
    return known;
  }

  private async trackRepos(projectId: string, name: string, phase: TaskFolderStatus["phase"], repos: readonly { readonly name: string; readonly path: string }[], sessions: readonly string[]): Promise<void> {
    const key = keyOf(projectId, name);
    await this.tracking.get(key);
    const signature = `${phase}\0${repos.map((repo) => repo.path).join("\0")}`;
    const known = this.tracked.get(key);
    if (known?.signature === signature) {
      this.tracked.set(key, { ...known, sessions });
      return;
    }
    const work = (async (): Promise<void> => {
      const found = await Promise.all(repos.map(async (repo): Promise<IWatchedRepo | null> => {
        try {
          return { name: repo.name, path: repo.path, ...(await this.dirsOf(repo.path)) };
        } catch {
          return null; // a repo git cannot read is left out
        }
      }));
      this.watcher.track(projectId, name, found.filter((repo): repo is IWatchedRepo => repo !== null), phase);
      this.tracked.set(key, { signature, sessions, names: new Map(repos.map((repo) => [repo.path, repo.name])) });
    })();
    this.tracking.set(key, work);
    try {
      await work;
    } finally {
      if (this.tracking.get(key) === work) this.tracking.delete(key);
    }
  }

  private viewOf(status: TaskFolderStatus): WorkspaceStatusView {
    const names = this.tracked.get(keyOf(status.projectId, status.name))?.names ?? new Map<string, string>();
    const repos = status.repos.map(({ repo, branch, headId, dirtyCount, ahead, behind, base }) => ({ name: names.get(repo) ?? repo, branch, headId, dirtyCount, ahead, behind, base }));
    return { name: status.name, phase: status.phase, freshness: status.freshness, repos };
  }

  private async announce(status: TaskFolderStatus): Promise<void> {
    const key = keyOf(status.projectId, status.name);
    if (this.priming.has(key)) return;
    const names = this.tracked.get(key)?.names ?? new Map<string, string>();
    const nameOf = (path: string): string => names.get(path) ?? path;
    await publishHostEvent(this.host, EventType.TaskFolderChanged, status.projectId, {
      project_id: status.projectId,
      name: status.name,
      repos: status.repos.map((repo) => nameOf(repo.repo)),
      branches: Object.fromEntries(status.repos.map((repo) => [nameOf(repo.repo), repo.branch])),
      phase: status.phase,
    });
  }

  /** Follows the end of turns: a session bound to a tracked folder refreshes it. Started at first use. */
  private listen(): void {
    this.listening ??= (async () => {
      const bus = await this.host.bus();
      for await (const item of bus.subscribe([EventType.TurnEnded], { signal: this.stop.signal })) {
        if ("kind" in item && item.kind === "gap") continue;
        void this.onTurnEnd(item as BusEvent);
      }
    })().catch(() => undefined);
  }

  private async onTurnEnd(event: BusEvent): Promise<void> {
    const sessionId = event.subject ?? (typeof event.data["session_id"] === "string" ? event.data["session_id"] : null);
    if (sessionId === null) return;
    for (const [key, entry] of [...this.tracked]) {
      if (!entry.sessions.includes(sessionId)) continue;
      const [projectId, name] = key.split("\0");
      if (projectId !== undefined && name !== undefined) await this.watcher.refresh(projectId, name, RefreshReason.TurnEnd);
    }
  }
}

const services = new WeakMap<object, TaskFolderStatusService>();

/** The one status service of a host, made at first use. */
export function statusServiceOf(host: StatusServiceHost, options?: IStatusServiceOptions): TaskFolderStatusService {
  let service = services.get(host);
  if (service === undefined) {
    service = new TaskFolderStatusService({ tenant: host.tenant, bus: () => host.bus(), listWorkspaces: (input) => host.listProjectWorkspaces(input) }, options);
    services.set(host, service);
  }
  return service;
}

/** Stops the host's status service, when it made one. */
export function disposeStatusService(host: object): void {
  services.get(host)?.dispose();
  services.delete(host);
}
