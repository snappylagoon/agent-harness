import type { DemoSession, DemoTurn } from "./Backend";


export type DemoContext = {
  readonly operator: boolean;
  labelsMode?: (sessionId: string) => string;
  bindSession?: (sessionId: string, project: string | undefined, workspace: string | undefined) => void;
  inheritSessionBinding?: (sessionId: string, parentId: string) => void;
  sessionsOfProject?: (projectId: string) => ReadonlySet<string>;
  copyBinding?: (fromSessionId: string, toSessionId: string) => void;
  isProjectBound?: (sessionId: string) => boolean;
  projectIdOfSession?: (sessionId: string) => string | null;
  taskFolderOf?: (sessionId: string) => { name: string; repos: { name: string; path: string; branch: string | null }[] | null } | undefined;
  gitReposOf?: (sessionId: string) => { name: string; path: string; branch: string | null; workspace: string | null }[];
  setGitBranch?: (sessionId: string, path: string, branch: string) => void;
  projectGitReposOf?: (projectId: string, workspace?: string) => { name: string; path: string; branch: string | null; workspace: string | null }[];
  setProjectGitBranch?: (projectId: string, workspace: string | undefined, path: string, branch: string) => void;
  assertTaskFolder?: (sessionId: string) => void;
  publish?: (type: string, subject: string | null, data: Record<string, unknown>) => void;
  readonly delayMs: number;
  nextId(prefix: string): string;
  now(): string;
  readonly sessions: Map<string, DemoSession>;
  readonly turns: Map<string, DemoTurn>;
  sessionOf(id: string): DemoSession;
  sessionView(session: DemoSession): Record<string, unknown>;
  timelineTurns(sessionId: string, timelineId: string): DemoTurn[];
};

export const money = (value: number): string => String(Number(value.toFixed(6)));
