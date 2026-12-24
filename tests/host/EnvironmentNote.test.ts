import { describe, expect, test } from "bun:test";

import { environmentNote } from "@agent-harness/host/EnvironmentNote";
import { NOTE_SOURCES, NoteName, composeNotes } from "@agent-harness/host/Notes";
import type { SessionNoteContext } from "@agent-harness/host/Notes";
import { shellName } from "@agent-harness/host/SystemInfo";
import type { SystemInfo } from "@agent-harness/host/SystemInfo";


const lisbon: SystemInfo = { platform: "linux", arch: "x64", osVersion: "Test OS 1.0", shell: "bash", timeZone: "Europe/Lisbon" };
const context = (settings: object, system: SystemInfo = lisbon): SessionNoteContext => ({
  session: {} as SessionNoteContext["session"],
  settings: settings as SessionNoteContext["settings"],
  folders: null,
  project: null,
  now: () => new Date("2026-12-09T10:00:00Z"),
  git: { read: async () => null, identity: async () => ({ name: null, email: null }) },
  workspace: null,
  redact: (text) => text,
  system,
});

describe("environmentNote", () => {
  test("tells the machine facts, with no date: the reminder has the time", () => {
    expect(environmentNote({ system: lisbon })).toEqual({
      fields: { environment: { platform: "linux (x64)", os_version: "Test OS 1.0", shell: "bash", timezone: "Europe/Lisbon" } },
    });
  });

  test.each([
    ["unset", {}, true],
    ["names git only", { notes: { enabled: ["git"] } }, false],
    ["names environment", { notes: { enabled: [NoteName.Environment] } }, true],
  ] as const)("the gate, setting %s", async (_label, settings, present) => {
    const notes = await composeNotes(NOTE_SOURCES, context(settings));
    expect(notes.some((note) => /^environment:/m.test(note.text))).toBe(present);
  });
});

describe("shellName", () => {
  test.each([
    ["SHELL set", { SHELL: "/usr/bin/bash" }, "win32", "bash"],
    ["win32 with PSModulePath", { PSModulePath: "C:\\x" }, "win32", "powershell"],
    ["win32 without", {}, "win32", "cmd"],
    ["linux without SHELL", {}, "linux", "sh"],
  ] as const)("%s", (_label, env, platform, expected) => {
    expect(shellName(env, platform)).toBe(expected);
  });
});
