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


export const PROJECT_NOTE = NoteName.Project;

export type BoundRemote = { readonly name: string; readonly url: string; readonly forge: string | null };

export type BoundRepo = {
  readonly name: string;
  readonly path: string;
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
  readonly folder: string;
  readonly workspace: string | null;
  readonly repos: readonly BoundRepo[];
  readonly writer?: string | null;
};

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
    repos: repos.map((repo) => {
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

export const repoPathOf = (repo: BoundRepo): string => repo.worktree ?? repo.path;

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

export class ProjectBindings {
  private readonly bindings = new Map<string, SessionBinding>();

  private readonly references = new Map<string, readonly string[]>();

  readonly chats = new ChatReaches();

  private load: ((session: Session) => Promise<SessionBinding | null>) | null = null;

  private terminalPort: ((who: { readonly sessionId: string; readonly caller: AiCaller }) => AgentTerminalPort | null) | null = null;

  attachTerminals(port: (who: { readonly sessionId: string; readonly caller: AiCaller }) => AgentTerminalPort | null): void {
    this.terminalPort = port;
  }

  readonly terminalsOf = (context: ToolCallContext): AgentTerminalPort | null =>
    context.sessionId === null || context.caller === null || this.terminalPort === null ? null : this.terminalPort({ sessionId: context.sessionId, caller: context.caller });

  attach(load: (session: Session) => Promise<SessionBinding | null>): void {
    this.load = load;
  }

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

  setReferences(sessionId: string, paths: readonly string[]): void {
    if (paths.length === 0) {
      this.references.delete(sessionId);
    } else {
      this.references.set(sessionId, paths);
    }
  }

  referencesOf(sessionId: string): readonly string[] {
    return this.references.get(sessionId) ?? [];
  }

  get(sessionId: string): SessionBinding | null {
    return this.bindings.get(sessionId) ?? null;
  }

  readonly folderOf = (context: ToolCallContext): string | undefined => (context.sessionId === null ? undefined : this.bindings.get(context.sessionId)?.folder);

  readonly projectBound = (context: ToolCallContext): boolean => context.sessionId !== null && this.get(context.sessionId) !== null;

  readonly foldersOf = (context: ToolCallContext): readonly WorkspaceFolder[] => {
    if (context.sessionId === null) {
      return [];
    }
    const repos = this.bindings.has(context.sessionId)
      ? (this.bindings.get(context.sessionId)?.repos ?? []).map((repo) => ({ path: repo.path, access: repo.access }))
      : this.chats.get(context.sessionId);
    return [...repos, ...(this.references.get(context.sessionId) ?? []).map((path) => ({ path, access: WorkspaceAccess.Ask }))];
  };

  readonly writeRefusalOf = (context: ToolCallContext): string | null => {
    const id = context.sessionId;
    const writer = id === null ? null : (this.bindings.get(id)?.writer ?? null);
    return id !== null && mustRefuseWrite(id, writer) ? writer : null;
  };

  readonly checkoutsOf = (context: ToolCallContext): readonly TaskCheckout[] =>
    context.sessionId === null
      ? []
      : (this.bindings.get(context.sessionId)?.repos ?? []).flatMap((repo) => (repo.worktree !== null && repo.worktree !== undefined && repo.kind === ProjectRepoKind.Git ? [{ name: repo.name, main: repo.path, worktree: repo.worktree }] : []));
}

export function projectNote(binding: SessionBinding, references: readonly string[] = []): AiTurnNote {
  const repos = binding.repos.map((repo) => {
    const remotes = repo.remotes.map((remote) => `${remote.name} ${remote.url}${remote.forge === null ? "" : ` [${remote.forge}]`}`).join(", ");
    const tree = repo.worktree ?? null;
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
