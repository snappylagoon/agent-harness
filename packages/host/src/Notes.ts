import type { AiTurnNote } from "@agent-harness/agent";
import { referencePathsOf, type runningChildren } from "@agent-harness/sessions";
import type { Session, SessionConfig } from "@agent-harness/sessions";

import { environmentNote } from "./EnvironmentNote";
import { gitNote } from "./GitNote";
import type { GitReader } from "./GitReader";
import { meterNote } from "./MeterNote";
import type { MeterReading } from "./MeterNote";
import { NoteName, noteEnabled } from "./NoteName";
import { projectNote } from "./ProjectBinding";
import type { SessionBinding } from "./ProjectBinding";
import { systemReminderNote } from "./SystemReminderNote";
import type { SystemInfo } from "./SystemInfo";
import { userNote } from "./UserNote";
import { foldersNote } from "./Workspace";
import type { GivenFolder } from "./Workspace";

export { NoteName } from "./NoteName";
export type { MeterReading } from "./MeterNote";
export type { GitIdentity, GitReader, GitRepoState } from "./GitReader";

export type SessionNoteContext = {
  readonly session: Session;
  readonly settings: SessionConfig;
  readonly folders: readonly GivenFolder[] | null;
  readonly shell?: string | null;
  readonly project: SessionBinding | null;
  readonly now: () => Date;
  readonly git: GitReader;
  readonly workspace: string | null;
  readonly redact: (text: string) => string;
  readonly system: SystemInfo;
  readonly meter?: () => Promise<MeterReading | null>;
  readonly runningChildren?: () => ReturnType<typeof runningChildren>;
};

export type NoteSource = {
  readonly name: string;
  build(context: SessionNoteContext): Promise<AiTurnNote | null>;
};

function gated(name: string, build: NoteSource["build"]): NoteSource {
  return { name, build: async (context) => (noteEnabled(context.settings, name) ? build(context) : null) };
}

export const NOTE_SOURCES: readonly NoteSource[] = [
  { name: NoteName.Folders, build: async (context) => (context.folders === null ? null : foldersNote(context.folders, context.shell ?? null)) },
  { name: NoteName.Project, build: async (context) => (context.project === null ? null : projectNote(context.project, referencePathsOf(context.settings))) },
  gated(NoteName.Environment, async (context) => environmentNote(context)),
  gated(NoteName.Git, gitNote),
  gated(NoteName.User, userNote),
  gated(NoteName.Meter, meterNote),
  { name: NoteName.SystemReminder, build: systemReminderNote },
];

const NOTE_TIMEOUT_MS = 2000;

export type ComposeOptions = {
  readonly timeoutMs?: number;
  readonly onSkip?: (name: string, error: unknown) => void;
};

export async function composeNotes(sources: readonly NoteSource[], context: SessionNoteContext, options: ComposeOptions = {}): Promise<readonly AiTurnNote[]> {
  const timeoutMs = options.timeoutMs ?? NOTE_TIMEOUT_MS;
  const run = async (source: NoteSource): Promise<AiTurnNote | null> => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      const timeout = new Promise<never>((_resolve, reject) => {
        timer = setTimeout(() => reject(new Error(`note source ${source.name} timed out after ${timeoutMs} ms`)), timeoutMs);
      });
      return await Promise.race([source.build(context), timeout]);
    } catch (error) {
      options.onSkip?.(source.name, error);
      return null;
    } finally {
      clearTimeout(timer);
    }
  };
  const notes = await Promise.all(sources.map(run));
  return notes.filter((note): note is AiTurnNote => note !== null);
}
