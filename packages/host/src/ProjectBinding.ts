import { existsSync, readFileSync, statSync } from "node:fs";
import { dirname, isAbsolute, join, resolve } from "node:path";

import { WorkspaceAccess, projectFolder } from "@agent-harness/agent";
import type { AiTurnNote, TaskCheckout, ToolCallContext, WorkspaceFolder } from "@agent-harness/agent";
import { ProjectRepoKind } from "@agent-harness/core";
import type { AgentTerminalPort, AiCaller, ProjectKind } from "@agent-harness/core";
import { ChatReaches } from "./ChatReach";
import { NoteName } from "./NoteName";
import { SessionState } from "@agent-harness/sessions";
import type { ISessionUnitOfWork, Session } from "@agent-harness/sessions";
import { mustRefuseWrite, taskFolderWriter } from "./TaskFolderWriter";

/**
 * The binding of a session to a project, as the file tools and the model see it (docs/AGENT_SESSIONS.md, "A session in a project").
 *
 * The tools resolve their folder and the folders they may reach synchronously, and the binding is in the database, so the host keeps
 * the bindings it has read in memory: `refresh` reads one session's (every turn, and when a session is made or its workspace is
 * asked for), and the hooks given to the built-in tools row (`sessionFolder`, `sessionFolders`) only read the map.
 */

/** The name of the turn note that tells the model its project (`<note name="project">`). */
export const PROJECT_NOTE = NoteName.Project;

export type BoundRemote = { readonly name: string; readonly url: string; readonly forge: string | null };

/** A repo of the bound project, as told to the model and given to the file tools. */
export type BoundRepo = {
  readonly name: string;
  /** The linked repo: the main checkout (or folder) the project was given. */
  readonly path: string;
  /**
   * Where the session works on it when it is in a task folder: `<task folder>/<repo name>` (a git worktree on the task's branch, or a link to a
   * folder repo); null when the session is not in a task folder or the task folder holds no such repo. The model is told this path, never `path`.
   */
  readonly worktree?: string | null;
  readonly kind: ProjectRepoKind;
  readonly branch: string | null;
  readonly remotes: readonly BoundRemote[];
  readonly access: WorkspaceAccess;
};

export type SessionBinding = {
  readonly projectId: string;
  readonly name: string;
  readonly kind: ProjectKind;
  /** The folder the session works in: the project's root, or its task folder. */
  readonly folder: string;
  readonly workspace: string | null;
  readonly repos: readonly BoundRepo[];
  /** The session that may write in the task folder (see `TaskFolderWriter.ts`); null or absent when the session is not in a task folder. */
  readonly writer?: string | null;
};

/** The branch a linked worktree is on, read from its files (no git needed); null when it cannot be read or HEAD is detached. */
export function worktreeBranch(worktree: string): string | null {
  try {
    const marker = join(worktree, ".git");
    let gitdir = marker;
    if (statSync(marker).isFile()) {
      const pointer = /^gitdir:\s*(.+)$/m.exec(readFileSync(marker, "utf8"))?.[1]?.trim();
      if (pointer === undefined) {
        return null;
      }
      gitdir = isAbsolute(pointer) ? pointer : resolve(dirname(marker), pointer);
    }
    return /^ref:\s*refs\/heads\/(.+)$/m.exec(readFileSync(join(gitdir, "HEAD"), "utf8"))?.[1]?.trim() ?? null;
  } catch {
    return null;
  }
}

/** The writer of task folder `workspace` of the project: the earliest bound session that is not closed. */
export async function writerOf(uow: ISessionUnitOfWork, projectId: string, workspace: string): Promise<string | null> {
  const candidates = [];
  for (const one of await uow.sessionProjects.listByProject(projectId)) {
    if (one.workspace !== workspace) {
      continue;
    }
    const other = await uow.sessions.get(one.sessionId);
    if (other !== null) {
      candidates.push({ sessionId: other.id, createdAt: other.createdAt, closed: other.state === SessionState.Closed });
    }
  }
  return taskFolderWriter(candidates);
}

/** The binding of `session` read from the database, or null when it is bound to none (or its project is gone). */
export async function loadBinding(uow: ISessionUnitOfWork, session: Session): Promise<SessionBinding | null> {
  const bound = await uow.sessionProjects.get(session.id);
  if (bound === null) {
    return null;
  }
  const project = await uow.projects.get(session.tenant, bound.projectId);
  if (project === null) {
    return null;
  }
  const repos = await uow.projects.listRepos(project.id);
  const folder = projectFolder({ projectRoot: project.rootPath, workspace: bound.workspace });
  const writer = bound.workspace === null ? null : await writerOf(uow, project.id, bound.workspace);
  return {
    projectId: project.id,
    name: project.name,
    kind: project.kind,
    folder,
    workspace: bound.workspace,
    writer,
    // the project has no access setting yet: a write in a repo asks first
    repos: repos.map((repo) => {
      // in a task folder the repo is worked on where the folder holds it: its worktree (on the task's own branch), not the linked checkout
      const tree = bound.workspace === null ? null : join(folder, repo.name);
      const worktree = tree !== null && existsSync(tree) ? tree : null;
      return {
      name: repo.name,
      path: repo.path,
      worktree,
      kind: repo.kind,
      branch: (worktree === null ? null : worktreeBranch(worktree)) ?? repo.detected?.branch ?? null,
      remotes: (repo.detected?.remotes ?? []).map((remote) => ({ name: remote.name, url: remote.url, forge: remote.forge })),
      access: WorkspaceAccess.Ask,
      };
    }),
  };
}

/** What the model is told a repo is called: the path it works in (the task folder's worktree when there is one). */
export const repoPathOf = (repo: BoundRepo): string => repo.worktree ?? repo.path;

/**
 * The working directory a CLI harness should start in for a project-bound session:
 * a single-repo (or single-git-repo) project focuses directly on that repo's active checkout
 * (`repo.path` in the project root, or `repo.worktree` in a task folder) rather than the empty
 * `<projects base>/<slug>` container; multi-repo or empty projects stay in `binding.folder`.
 */
export function projectHarnessCwd(binding: SessionBinding): string {
  const focus = (repo: BoundRepo): string => (binding.workspace === null ? repo.path : (repo.worktree ?? binding.folder));
  if (binding.repos.length === 1) {
    return focus(binding.repos[0] as BoundRepo);
  }
  const gitRepos = binding.repos.filter((repo) => repo.kind === ProjectRepoKind.Git);
  if (gitRepos.length === 1) {
    return focus(gitRepos[0] as BoundRepo);
  }
  return binding.folder;
}

/** The bindings the host has read, by session id, and the hooks that serve them to the file tools. */
export class ProjectBindings {
  private readonly bindings = new Map<string, SessionBinding>();

  private readonly references = new Map<string, readonly string[]>();

  /** The folders a chat (a session bound to no project) reaches (ChatReach.ts); `foldersOf` serves them to a session with no binding. */
  readonly chats = new ChatReaches();

  private load: ((session: Session) => Promise<SessionBinding | null>) | null = null;

  private terminalPort: ((who: { readonly sessionId: string; readonly caller: AiCaller }) => AgentTerminalPort | null) | null = null;

  /** Where the terminal tools' port comes from (the host sets it: null when terminals are off). */
  attachTerminals(port: (who: { readonly sessionId: string; readonly caller: AiCaller }) => AgentTerminalPort | null): void {
    this.terminalPort = port;
  }

  /** The `terminals` hook: the port of the call's session, or null when the call has no session or caller, or terminals are off. */
  readonly terminalsOf = (context: ToolCallContext): AgentTerminalPort | null =>
    context.sessionId === null || context.caller === null || this.terminalPort === null ? null : this.terminalPort({ sessionId: context.sessionId, caller: context.caller });

  /** Where bindings are read from (the host sets it once it is open). */
  attach(load: (session: Session) => Promise<SessionBinding | null>): void {
    this.load = load;
  }

  /** Read the session's binding now; a session with none loses its entry. */
  async refresh(session: Session): Promise<SessionBinding | null> {
    const binding = this.load === null ? null : await this.load(session);
    this.set(session.id, binding);
    return binding;
  }

  set(sessionId: string, binding: SessionBinding | null): void {
    if (binding === null) {
      this.bindings.delete(sessionId);
    } else {
      this.bindings.set(sessionId, binding);
    }
  }

  /** The reference folders of a session (its layer's `references.paths`), set on each turn; none removes the entry. */
  setReferences(sessionId: string, paths: readonly string[]): void {
    if (paths.length === 0) {
      this.references.delete(sessionId);
    } else {
      this.references.set(sessionId, paths);
    }
  }

  /** The reference folders of a session as set on its last turn. */
  referencesOf(sessionId: string): readonly string[] {
    return this.references.get(sessionId) ?? [];
  }

  get(sessionId: string): SessionBinding | null {
    return this.bindings.get(sessionId) ?? null;
  }

  /** The `sessionFolder` hook of the built-in tools row. */
  readonly folderOf = (context: ToolCallContext): string | undefined => (context.sessionId === null ? undefined : this.bindings.get(context.sessionId)?.folder);

  /** The `projectBound` hook: a session bound to a project reaches its project's folders only, not the folders given for chats. */
  readonly projectBound = (context: ToolCallContext): boolean => context.sessionId !== null && this.get(context.sessionId) !== null;

  /** The `sessionFolders` hook: the repos of the bound project with the access they have, then the session's reference folders. */
  readonly foldersOf = (context: ToolCallContext): readonly WorkspaceFolder[] => {
    if (context.sessionId === null) {
      return [];
    }
    // a chat has no binding: its own list (and the project's repos when it asked for them), then the same reference folders
    const repos = this.bindings.has(context.sessionId)
      ? (this.bindings.get(context.sessionId)?.repos ?? []).map((repo) => ({ path: repo.path, access: repo.access }))
      : this.chats.get(context.sessionId);
    // reference folders: read; a write there asks first, never full
    return [...repos, ...(this.references.get(context.sessionId) ?? []).map((path) => ({ path, access: WorkspaceAccess.Ask }))];
  };

  /** The `sessionWriteRefusal` hook: the writer's session id when this session is in a task folder and is not its writer; else null. */
  readonly writeRefusalOf = (context: ToolCallContext): string | null => {
    const id = context.sessionId;
    const writer = id === null ? null : (this.bindings.get(id)?.writer ?? null);
    return id !== null && mustRefuseWrite(id, writer) ? writer : null;
  };

  /** The `sessionCheckouts` hook: the git repos of a session in a task folder, each with its linked checkout and its worktree (`bash` refuses the checkout). */
  readonly checkoutsOf = (context: ToolCallContext): readonly TaskCheckout[] =>
    context.sessionId === null
      ? []
      : (this.bindings.get(context.sessionId)?.repos ?? []).flatMap((repo) => (repo.worktree !== null && repo.worktree !== undefined && repo.kind === ProjectRepoKind.Git ? [{ name: repo.name, main: repo.path, worktree: repo.worktree }] : []));
}

/**
 * The project as a turn note (`TurnNote.ts`): written on the first turn and again only when the text changes (a repo's branch or remotes,
 * a repo added or removed). Never idle: a bound session always tells it.
 */
export function projectNote(binding: SessionBinding, references: readonly string[] = []): AiTurnNote {
  const repos = binding.repos.map((repo) => {
    const remotes = repo.remotes.map((remote) => `${remote.name} ${remote.url}${remote.forge === null ? "" : ` [${remote.forge}]`}`).join(", ");
    const tree = repo.worktree ?? null;
    // in a task folder the repo is named by its worktree: the linked checkout is not written while the task folder is in use
    const kind = tree === null ? repo.kind : `${repo.kind}, the task folder's worktree of ${repo.path}, which you do not write to`;
    return `${repo.name}: ${repoPathOf(repo)} (${kind}, branch ${repo.branch ?? "none"}, remotes ${remotes === "" ? "none" : remotes})`;
  });
  return {
    name: PROJECT_NOTE,
    idle: false,
    text: [
      `You work in the project "${binding.name}" (kind ${binding.kind}). Your working folder is ${binding.folder}${binding.workspace === null ? "" : ` (task folder ${binding.workspace})`}.`,
      repos.length === 0 ? "The project has no repos." : `Its repos, which you name by absolute path: ${repos.join("; ")}.`,
      "Active permissions, explicit rules and safety guards decide write approval.",
      ...(references.length === 0 ? [] : [`Reference folders you may read, not change: ${references.join(", ")}.`]),
      "This replaces any earlier project note.",
    ].join(" "),
  };
}
