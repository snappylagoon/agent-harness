import { describe, expect, test } from "bun:test";

import type { AiTurnNote } from "@agent-harness/agent/TurnNote";
import { aiMessageWithTurnNotes } from "@agent-harness/agent/TurnNote";
import { continuedConversationPrompt, type AiAgentContext } from "@agent-harness/agent";
import { AiRole, aiMessageFromText } from "@agent-harness/core";
import { SessionTurnState } from "@agent-harness/sessions";
import { ProjectKind, ProjectRepoKind } from "@agent-harness/core";
import { NOTE_SOURCES, NoteName, composeNotes } from "@agent-harness/host/Notes";
import type { NoteSource, SessionNoteContext } from "@agent-harness/host/Notes";
import { projectNote } from "@agent-harness/host/ProjectBinding";
import type { SessionBinding } from "@agent-harness/host/ProjectBinding";
import { foldersNote } from "@agent-harness/host/Workspace";
import type { GivenFolder } from "@agent-harness/host/Workspace";

// The note sources of the host: their order, the skip rule (a source that throws or hangs never fails the turn), and the unchanged text of the folders and project notes.

const folders: readonly GivenFolder[] = [{ path: "/b", access: "ask" }, { path: "/a", access: "full" }];
const project: SessionBinding = {
  projectId: "p1",
  name: "Shop",
  kind: ProjectKind.Coding,
  folder: "/base/shop",
  workspace: null,
  repos: [{ name: "api", path: "/r/api", kind: ProjectRepoKind.Git, branch: "main", remotes: [], access: "ask" }],
};

const context = (overrides: Partial<SessionNoteContext> = {}): SessionNoteContext => ({
  session: { id: "sess-1" } as SessionNoteContext["session"],
  // no gated note is on: the folders and project tests see only their own notes
  settings: { notes: { enabled: [] } } as SessionNoteContext["settings"],
  folders: null,
  project: null,
  now: () => new Date(0),
  git: { read: async () => null, identity: async () => ({ name: null, email: null }) },
  workspace: null,
  redact: (text) => text,
  system: { platform: "linux", arch: "x64", osVersion: "test", shell: "bash", timeZone: "UTC" },
  ...overrides,
});

const source = (name: string, build: NoteSource["build"]): NoteSource => ({ name, build });
const note = (name: string): AiTurnNote => ({ name, text: name, idle: false });
const names = (notes: readonly AiTurnNote[]): string[] => notes.map((entry) => entry.name);

describe("the note sources", () => {
  test("are registered in a fixed order", () => {
    expect(NOTE_SOURCES.map((entry) => entry.name)).toEqual([NoteName.Folders, NoteName.Project, NoteName.Environment, NoteName.Git, NoteName.User, NoteName.Meter, NoteName.SystemReminder]);
  });

  test("system_reminder sends YAML with session_id, time, project repos/branch, and running_subagents on every new request", async () => {
    const active = [{ session_id: "child-1", agent: "builder", turn_id: "turn", state: SessionTurnState.Running }];
    const ctx = context({
      project: { ...project, workspace: "feat-x" },
      now: () => new Date("2026-12-20T02:05:01.000Z"),
      git: {
        read: async (root) => ({ name: "api", root, branch: "feat-x", defaultBranch: "main", head: "abc1234", userName: null, changes: [], commits: [] }),
        identity: async () => ({ name: null, email: null }),
      },
      runningChildren: async () => active,
    });
    const firstNotes = await composeNotes(NOTE_SOURCES, ctx);
    const reminder = firstNotes.find((n) => n.name === NoteName.SystemReminder)!;
    expect(reminder.always).toBe(true);
    expect(reminder.text).not.toContain("<system-reminder>");
    expect(reminder.text).toBe(
      [
        "session_id: sess-1",
        "time: 2026-12-20T02:05:01.000Z",
        "task_folder: feat-x",
        "repos:",
        "  - name: api",
        "    path: /r/api",
        "    branch: feat-x",
        "running_subagents:",
        "  - session_id: child-1",
        "    agent: builder",
        "    state: running",
      ].join("\n"),
    );

    // Even with identical content on the next request, `always: true` attaches it again.
    const history = [aiMessageWithTurnNotes(aiMessageFromText(AiRole.USER, "start"), [], firstNotes)];
    const second = aiMessageWithTurnNotes(aiMessageFromText(AiRole.USER, "again"), history, firstNotes);
    expect(second.content.some((p) => p.kind === "text" && p.text.startsWith('<note name="system_reminder">'))).toBe(true);
  });

  test("a resumed harness receives the empty YAML running_subagents replacing a vanished child", async () => {
    const active = [{ session_id: "child", agent: "builder", turn_id: "turn", state: SessionTurnState.Running }];
    const previous = await composeNotes(NOTE_SOURCES, context({ runningChildren: async () => active }));
    const history = [aiMessageWithTurnNotes(aiMessageFromText(AiRole.USER, "start"), [], previous)];
    const empty = await composeNotes(NOTE_SOURCES, context({ runningChildren: async () => [] }));
    const message = aiMessageWithTurnNotes(aiMessageFromText(AiRole.USER, "continue"), history, empty);
    const prompt = continuedConversationPrompt({ turn: { messages: [message] } } as AiAgentContext);
    expect(prompt).toContain("running_subagents: []");
    expect(prompt).not.toContain("session_id: child");
  });

  test.each([
    ["folders only", { folders }, [NoteName.Folders, NoteName.SystemReminder]],
    ["project only", { project }, [NoteName.Project, NoteName.SystemReminder]],
    ["both, folders first", { folders, project }, [NoteName.Folders, NoteName.Project, NoteName.SystemReminder]],
    ["neither", {}, [NoteName.SystemReminder]],
  ] as const)("%s", async (_label, overrides, expected) => {
    expect(names(await composeNotes(NOTE_SOURCES, context(overrides)))).toEqual([...expected]);
  });

  test("the folders and project text is the text of the note builders", async () => {
    const notes = await composeNotes(NOTE_SOURCES, context({ folders, project }));
    expect(notes.slice(0, 2)).toEqual([foldersNote(folders), projectNote(project)]);
    expect(notes[2]?.name).toBe(NoteName.SystemReminder);
  });
});

describe("composeNotes", () => {
  test("skips a source that throws, keeps the others in order, and reports it", async () => {
    const skipped: [string, unknown][] = [];
    const sources = [source("a", async () => note("a")), source("bad", async () => { throw new Error("boom"); }), source("c", async () => note("c"))];
    const notes = await composeNotes(sources, context(), { onSkip: (name, error) => skipped.push([name, error]) });
    expect(names(notes)).toEqual(["a", "c"]);
    expect(skipped.map(([name]) => name)).toEqual(["bad"]);
    expect((skipped[0]?.[1] as Error).message).toBe("boom");
  });

  test("skips a source that never resolves after its timeout", async () => {
    const skipped: string[] = [];
    const sources = [source("hang", () => new Promise<AiTurnNote | null>(() => undefined)), source("ok", async () => note("ok"))];
    const notes = await composeNotes(sources, context(), { timeoutMs: 10, onSkip: (name) => skipped.push(name) });
    expect(names(notes)).toEqual(["ok"]);
    expect(skipped).toEqual(["hang"]);
  });
});
