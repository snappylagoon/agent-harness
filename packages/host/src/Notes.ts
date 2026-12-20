import type { AiTurnNote } from "@agent-harness/agent";
import { AGENT_SESSION } from "@agent-harness/core";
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
import type { SystemInfo } from "./SystemInfo";
import { userNote } from "./UserNote";
import { foldersNote } from "./Workspace";
import type { GivenFolder } from "./Workspace";

export { NoteName } from "./NoteName";
export type { MeterReading } from "./MeterNote";
export type { GitIdentity, GitReader, GitRepoState } from "./GitReader";

/** What a note source sees of the turn: plain data, so a test builds it by hand. */
export type SessionNoteContext = {
  readonly session: Session;
  readonly settings: SessionConfig;
  /** The folders a person gave the file tools; null when the session has no working folder. */
  readonly folders: readonly GivenFolder[] | null;
  /** The shell of the session's bash tool, when one is enabled (the folders note then speaks of commands); absent or null otherwise. */
  readonly shell?: string | null;
  readonly project: SessionBinding | null;
  readonly now: () => Date;
  readonly git: GitReader;
  /** The session's working folder; null when it has none. */
  readonly workspace: string | null;
  /** Scrubs secrets out of a text (the secrets plugin's redactor, or the identity). */
  readonly redact: (text: string) => string;
  /** The machine the host runs on (a seam: a test gives a fixed value). */
  readonly system: SystemInfo;
  /** Where the session stands (the meter note); absent or null: the meter tells nothing. Lazy, so it costs nothing while the note is off. */
  readonly meter?: () => Promise<MeterReading | null>;
  readonly runningChildren?: () => ReturnType<typeof runningChildren>;
};

/** One turn note of the host: null when it has nothing to tell this turn. */
export type NoteSource = {
  readonly name: string;
  build(context: SessionNoteContext): Promise<AiTurnNote | null>;
};

/** A source that tells only when the session's `notes.enabled` setting names it. */
function gated(name: string, build: NoteSource["build"]): NoteSource {
  return { name, build: async (context) => (noteEnabled(context.settings, name) ? build(context) : null) };
}

/** The sources, in the order their notes are written. */
export const NOTE_SOURCES: readonly NoteSource[] = [
  { name: NoteName.Folders, build: async (context) => (context.folders === null ? null : foldersNote(context.folders, context.shell ?? null)) },
  { name: NoteName.Project, build: async (context) => (context.project === null ? null : projectNote(context.project, referencePathsOf(context.settings))) },
  // the last four are gated by the session setting notes.enabled; user and meter are off unless it names them
  gated(NoteName.Environment, async (context) => environmentNote(context)),
  gated(NoteName.Git, gitNote),
  gated(NoteName.User, userNote),
  gated(NoteName.Meter, meterNote),
  { name: NoteName.RunningChildren, build: async (context) => {
    if (context.runningChildren === undefined) return null;
    const children = await context.runningChildren();
    const data = JSON.stringify(children).replaceAll("<", "\\u003c");
    return { name: NoteName.RunningChildren, text: `<system-reminder>Current running child sessions: ${data}. Use ${AGENT_SESSION} without a target to refresh this list.</system-reminder>`, idle: false };
  } },
];

const NOTE_TIMEOUT_MS = 2000;

export type ComposeOptions = {
  readonly timeoutMs?: number;
  readonly onSkip?: (name: string, error: unknown) => void;
};

/**
 * The notes of a turn, in the order of `sources`. Each source has its own timeout; one that throws or times out is skipped
 * (`onSkip` hears of it) and never fails the turn. A source with nothing to tell is dropped.
 */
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
