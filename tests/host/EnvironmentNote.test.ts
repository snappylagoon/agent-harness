import { describe, expect, test } from "bun:test";

import { aiMessageWithTurnNotes } from "@agent-harness/agent/TurnNote";
import { AiRole } from "@agent-harness/core/Messages";
import type { AiMessage } from "@agent-harness/core/Messages";
import { environmentNote } from "@agent-harness/host/EnvironmentNote";
import { NOTE_SOURCES, NoteName, composeNotes } from "@agent-harness/host/Notes";
import type { SessionNoteContext } from "@agent-harness/host/Notes";
import { shellName } from "@agent-harness/host/SystemInfo";
import type { SystemInfo } from "@agent-harness/host/SystemInfo";

// The environment note: its exact text, the notes.enabled gate, the re-tell rule (once a day) and the shell name.

const lisbon: SystemInfo = { platform: "linux", arch: "x64", osVersion: "Test OS 1.0", shell: "bash", timeZone: "Europe/Lisbon" };
const at = (iso: string, system: SystemInfo = lisbon) => ({ now: () => new Date(iso), system });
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
const user = (text: string): AiMessage => ({ role: AiRole.USER, content: [{ kind: "text", text }] }) as unknown as AiMessage;

describe("environmentNote", () => {
  test("renders the lines in a fixed key order", () => {
    expect(environmentNote(at("2026-12-09T10:00:00Z"))).toEqual({
      name: NoteName.Environment,
      idle: false,
      text: "date: 2026-12-09\nplatform: linux (x64)\nos_version: Test OS 1.0\nshell: bash\ntimezone: Europe/Lisbon",
    });
  });

  test.each([
    ["unset", {}, true],
    ["names git only", { notes: { enabled: ["git"] } }, false],
    ["names environment", { notes: { enabled: [NoteName.Environment] } }, true],
  ] as const)("the gate, setting %s", async (_label, settings, present) => {
    const notes = await composeNotes(NOTE_SOURCES, context(settings));
    expect(notes.some((entry) => entry.name === NoteName.Environment)).toBe(present);
  });
});

describe("the re-tell rule", () => {
  const turn = (iso: string, history: readonly AiMessage[], system: SystemInfo = lisbon) =>
    aiMessageWithTurnNotes(user("hi"), history, environmentNote(at(iso, system)));

  test("first turn writes it, the same text later writes none", () => {
    const first = turn("2026-12-09T10:00:00Z", []);
    expect(first.content.length).toBe(2);
    expect(turn("2026-12-09T15:00:00Z", [first]).content.length).toBe(1);
  });

  test.each([
    ["the next day", "2026-12-10T10:00:00Z", lisbon],
    ["a zone edge: 23:30 UTC is the next day in Auckland", "2026-12-09T23:30:00Z", { ...lisbon, timeZone: "Pacific/Auckland" }],
  ] as const)("%s writes it once", (_label, iso, system) => {
    const first = turn("2026-12-09T10:00:00Z", [], system);
    const second = turn(iso, [first], system);
    expect(second.content.length).toBe(2);
    expect(turn(iso, [first, second], system).content.length).toBe(1);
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
