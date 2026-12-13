import { describe, expect, test } from "bun:test";

import { NOTE_SOURCES, NoteName, composeNotes } from "@agent-harness/host/Notes";
import type { SessionNoteContext } from "@agent-harness/host/Notes";
import { userNote } from "@agent-harness/host/UserNote";

// The user note: git identity, per-field setting override, no path, redaction, and the notes.enabled gate.

type Identity = { name: string | null; email: string | null };
const GIT: Identity = { name: "Ada", email: "ada@x.io" };

const context = (settings: object, git: Identity, over: Partial<SessionNoteContext> = {}): SessionNoteContext => ({
  session: { id: "s1" } as unknown as SessionNoteContext["session"],
  settings: settings as SessionNoteContext["settings"],
  folders: null,
  project: null,
  now: () => new Date(0),
  git: { read: async () => null, identity: async () => git },
  workspace: "/w",
  redact: (text) => text,
  system: { platform: "linux", arch: "x64", osVersion: "t", shell: "bash", timeZone: "UTC" },
  ...over,
});

describe("userNote", () => {
  const cases: ReadonlyArray<[string, object, Identity, Partial<SessionNoteContext>, string | null]> = [
    ["git identity only", {}, GIT, {}, "name: Ada\nemail: ada@x.io"],
    ["setting overrides the name, email from git", { notes: { user: { name: "Bo" } } }, GIT, {}, "name: Bo\nemail: ada@x.io"],
    ["setting gives both", { notes: { user: { name: "Bo", email: "bo@y.io" } } }, { name: null, email: null }, {}, "name: Bo\nemail: bo@y.io"],
    ["only the email is known", {}, { name: null, email: "ada@x.io" }, {}, "email: ada@x.io"],
    ["both unknown tells nothing", {}, { name: null, email: null }, {}, null],
    ["no path: the setting only", { notes: { user: { name: "Bo" } } }, GIT, { workspace: null }, "name: Bo"],
    ["no path, no setting tells nothing", {}, GIT, { workspace: null }, null],
    ["redaction applies", {}, GIT, { redact: (text) => text.replace("ada@x.io", "[redacted]") }, "name: Ada\nemail: [redacted]"],
  ];
  test.each(cases)("%s", async (_label, settings, git, over, expected) => {
    const note = await userNote(context(settings, git, over));
    expect(note === null ? null : note.text).toBe(expected);
    if (note !== null) expect(note.name).toBe(NoteName.User);
  });
});

describe("the user note gate", () => {
  test.each([
    ["unset: no user note", {}, []],
    ["enabled names user: the note", { notes: { enabled: ["user"] } }, [NoteName.User]],
  ] as const)("%s", async (_label, settings, expected) => {
    const notes = await composeNotes(NOTE_SOURCES, context(settings, GIT));
    expect(notes.filter((entry) => entry.name === NoteName.User).map((entry) => entry.name)).toEqual([...expected]);
  });
});
