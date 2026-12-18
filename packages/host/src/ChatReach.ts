import { WorkspaceAccess, sessionReach } from "@agent-harness/agent";
import type { SessionReachInput, ToolCallContext, WorkspaceFolder } from "@agent-harness/agent";
import { newSessionFolder } from "@agent-harness/sessions";
import type { ISessionUnitOfWork, Session } from "@agent-harness/sessions";

/**
 * What a chat (a session bound to no project) reaches (docs/specs/2026-12-18-chat-folder-scopes-plan.md, 3.2): its own list, and with the
 * project folders toggle on, the repos of its project as `ask`.
 *
 * Which project a chat names: a session has no project of its own except the `session_projects` row that makes it a project session. A chat
 * has none, so the only project it can name is the one its parent session is bound to (`parentSessionId`, for example a chat a project
 * session made). Without a parent, or with a parent bound to none, the toggle adds nothing.
 */

/** Copy the library into the chat's list once (the lazy seed; `seedOnce` is idempotent). */
export async function seedChatFolders(uow: ISessionUnitOfWork, sessionId: string, library: readonly WorkspaceFolder[]): Promise<void> {
  const rows = library.map((folder, position) => newSessionFolder({ sessionId, path: folder.path, access: folder.access, position }));
  await uow.sessionFolders.seedOnce(sessionId, rows, new Date());
}

/** The repos of the project the chat names (its parent session's project); empty when it names none. */
async function chatProjectRepos(uow: ISessionUnitOfWork, session: Session): Promise<readonly WorkspaceFolder[]> {
  if (session.parentSessionId === null) {
    return [];
  }
  const bound = await uow.sessionProjects.get(session.parentSessionId);
  if (bound === null) {
    return [];
  }
  const project = await uow.projects.get(session.tenant, bound.projectId);
  if (project === null) {
    return [];
  }
  return (await uow.projects.listRepos(project.id)).map((repo) => ({ path: repo.path, access: WorkspaceAccess.Ask }));
}

/** The inputs of `sessionReach` for a chat: the seeded list, the toggle and the project's repos (read only when the toggle is on). */
export async function loadChatReach(uow: ISessionUnitOfWork, session: Session, library: readonly WorkspaceFolder[]): Promise<SessionReachInput> {
  await seedChatFolders(uow, session.id, library);
  const chatList = (await uow.sessionFolders.list(session.id)).map((row) => ({ path: row.path, access: row.access as WorkspaceAccess }));
  const enabled = (await uow.sessionFolders.prefs(session.id))?.projectFoldersEnabled ?? false;
  return { projectBound: false, projectFolders: [], chatList, projectFoldersEnabled: enabled, chatProjectRepos: enabled ? await chatProjectRepos(uow, session) : [] };
}

/**
 * The chats' resolved folders, by session id. The tools resolve their folders synchronously and the list is in the database, so the host
 * reads each chat's reach into this map (every turn, and after each `session.folders.*` change) and the `sessionFolders` hook only reads it.
 */
export class ChatReaches {
  private readonly reaches = new Map<string, readonly WorkspaceFolder[]>();

  private library: (() => readonly WorkspaceFolder[]) | null = null;

  private run: (<T>(work: (uow: ISessionUnitOfWork) => Promise<T>) => Promise<T>) | null = null;

  /** Where the library and a unit of work come from (the host sets them once it is open). */
  attach(library: () => readonly WorkspaceFolder[], run: <T>(work: (uow: ISessionUnitOfWork) => Promise<T>) => Promise<T>): void {
    this.library = library;
    this.run = run;
  }

  /** Read the chat's reach now (through `uow` when the caller holds the lease) and keep it. */
  async refresh(session: Session, uow?: ISessionUnitOfWork): Promise<readonly WorkspaceFolder[]> {
    const library = this.library === null ? [] : this.library();
    const load = async (unit: ISessionUnitOfWork) => sessionReach(await loadChatReach(unit, session, library));
    const folders = uow !== undefined ? await load(uow) : this.run === null ? [] : await this.run(load);
    this.set(session.id, folders);
    return folders;
  }

  set(sessionId: string, folders: readonly WorkspaceFolder[]): void {
    this.reaches.set(sessionId, folders);
  }

  get(sessionId: string): readonly WorkspaceFolder[] {
    return this.reaches.get(sessionId) ?? [];
  }

  drop(sessionId: string): void {
    this.reaches.delete(sessionId);
  }

  /** The `sessionFolders` hook of a chat. */
  readonly foldersOf = (context: ToolCallContext): readonly WorkspaceFolder[] => (context.sessionId === null ? [] : this.get(context.sessionId));
}
