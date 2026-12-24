import { resolve } from "node:path";

import type { AiTurnNote } from "@agent-harness/agent";
import { yamlText } from "@agent-harness/core";
import { referencePathsOf, type runningChildren } from "@agent-harness/sessions";
import type { Session, SessionConfig } from "@agent-harness/sessions";

import { environmentNote } from "./EnvironmentNote";
import { gitNote } from "./GitNote";
import type { GitReader } from "./GitReader";
import { meterNote } from "./MeterNote";
import type { MeterReading } from "./MeterNote";
import { NoteName, noteEnabled } from "./NoteName";
import type { NoteSection } from "./NoteSection";
import { projectNote } from "./ProjectBinding";
import type { SessionBinding } from "./ProjectBinding";
import { sessionSection } from "./SystemReminderNote";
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
  build(context: SessionNoteContext): Promise<NoteSection | null>;
};

function gated(name: string, build: NoteSource["build"]): NoteSource {
  return { name, build: async (context) => (noteEnabled(context.settings, name) ? build(context) : null) };
}

export const NOTE_SOURCES: readonly NoteSource[] = [
  { name: NoteName.SystemReminder, build: sessionSection },
  { name: NoteName.Folders, build: async (context) => (context.folders === null ? null : foldersNote(context.folders)) },
  { name: NoteName.Project, build: async (context) => (context.project === null ? null : projectNote(context.project, referencePathsOf(context.settings))) },
  gated(NoteName.Environment, async (context) => environmentNote(context)),
  gated(NoteName.Git, gitNote),
  gated(NoteName.User, userNote),
  gated(NoteName.Meter, meterNote),
];

const NOTE_TIMEOUT_MS = 2000;

export type ComposeOptions = {
  readonly timeoutMs?: number;
  readonly onSkip?: (name: string, error: unknown) => void;
};

export async function composeNotes(sources: readonly NoteSource[], context: SessionNoteContext, options: ComposeOptions = {}): Promise<readonly AiTurnNote[]> {
  const timeoutMs = options.timeoutMs ?? NOTE_TIMEOUT_MS;
  const run = async (source: NoteSource): Promise<NoteSection | null> => {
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
  const sections = (await Promise.all(sources.map(run))).filter((section): section is NoteSection => section !== null);
  return sections.length === 0 ? [] : [systemReminder(sections, context.redact)];
}

type Repo = { readonly name: string; readonly path: string };

/** A repo told by two sources is one entry, matched by path; the later source's facts are the live ones. */
function mergedRepos(known: readonly Repo[], more: readonly Repo[]): Repo[] {
  const byPath = new Map(known.map((repo) => [resolve(repo.path), repo]));
  for (const repo of more) {
    const before = byPath.get(resolve(repo.path));
    byPath.set(resolve(repo.path), before === undefined ? repo : { ...before, ...repo, name: before.name, path: before.path });
  }
  return [...byPath.values()];
}

function redacted(value: unknown, redact: (text: string) => string): unknown {
  if (typeof value === "string") return redact(value);
  if (Array.isArray(value)) return value.map((item) => redacted(item, redact));
  if (value === null || typeof value !== "object") return value;
  return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, redacted(item, redact)]));
}

function systemReminder(sections: readonly NoteSection[], redact: (text: string) => string): AiTurnNote {
  const fields: Record<string, unknown> = {};
  for (const section of sections) {
    for (const [key, value] of Object.entries(section.fields)) {
      fields[key] = key === "repos" ? mergedRepos((fields[key] ?? []) as Repo[], value as Repo[]) : value;
    }
  }
  return {
    name: NoteName.SystemReminder,
    text: redact(yamlText(redacted(fields, redact)).trimEnd()),
    idle: false,
    sections: { always: sections.flatMap((section) => section.always ?? []), idle: sections.flatMap((section) => section.idle ?? []) },
  };
}
