import { WorkspaceAccess, sessionReach } from "@agent-harness/agent";
import type { SessionReachInput, ToolCallContext, WorkspaceFolder } from "@agent-harness/agent";
import { newSessionFolder } from "@agent-harness/sessions";
import type { ISessionUnitOfWork, Session } from "@agent-harness/sessions";


export async function seedChatFolders(uow: ISessionUnitOfWork, sessionId: string, library: readonly WorkspaceFolder[]): Promise<void> {
  const rows = library.map((folder, position) => newSessionFolder({ sessionId, path: folder.path, access: folder.access, position }));
  await uow.sessionFolders.seedOnce(sessionId, rows, new Date());
}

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

export async function loadChatReach(uow: ISessionUnitOfWork, session: Session, library: readonly WorkspaceFolder[]): Promise<SessionReachInput> {
  await seedChatFolders(uow, session.id, library);
  const chatList = (await uow.sessionFolders.list(session.id)).map((row) => ({ path: row.path, access: row.access as WorkspaceAccess }));
  const enabled = (await uow.sessionFolders.prefs(session.id))?.projectFoldersEnabled ?? false;
  return { projectBound: false, projectFolders: [], chatList, projectFoldersEnabled: enabled, chatProjectRepos: enabled ? await chatProjectRepos(uow, session) : [] };
}

export class ChatReaches {
  private readonly reaches = new Map<string, readonly WorkspaceFolder[]>();

  private library: (() => readonly WorkspaceFolder[]) | null = null;

  private run: (<T>(work: (uow: ISessionUnitOfWork) => Promise<T>) => Promise<T>) | null = null;

  attach(library: () => readonly WorkspaceFolder[], run: <T>(work: (uow: ISessionUnitOfWork) => Promise<T>) => Promise<T>): void {
    this.library = library;
    this.run = run;
  }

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

  readonly foldersOf = (context: ToolCallContext): readonly WorkspaceFolder[] => (context.sessionId === null ? [] : this.get(context.sessionId));
}
