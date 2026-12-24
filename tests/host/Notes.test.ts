import { describe, expect, test } from "bun:test";

import type { AiTurnNote } from "@agent-harness/agent/TurnNote";
import { aiMessageWithTurnNotes, aiNoteSections } from "@agent-harness/agent/TurnNote";
import { continuedConversationPrompt, type AiAgentContext } from "@agent-harness/agent";
import { AiRole, aiMessageFromText, type AiMessage } from "@agent-harness/core";
import { SessionTurnState } from "@agent-harness/sessions";
import { ProjectKind, ProjectRepoKind } from "@agent-harness/core";
import { NOTE_SOURCES, NoteName, composeNotes } from "@agent-harness/host/Notes";
import type { NoteSource, SessionNoteContext } from "@agent-harness/host/Notes";
import type { NoteSection } from "@agent-harness/host/NoteSection";
import type { SessionBinding } from "@agent-harness/host/ProjectBinding";
import type { GivenFolder } from "@agent-harness/host/Workspace";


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
const note = (name: string): NoteSection => ({ fields: { [name]: name } });
const keys = (notes: readonly AiTurnNote[]): string[] => [...aiNoteSections(notes[0]!.text).keys()];

describe("the system reminder", () => {
  const git: SessionNoteContext["git"] = {
    read: async () => ({ name: "api", root: "/r/api", branch: "feat-x", defaultBranch: "main", head: "abc1234", userName: null, changes: [], commits: [], viaMarker: false }),
    identity: async () => ({ name: null, email: null }),
  };
  const bound = () => context({ project, git, folders, settings: {} as SessionNoteContext["settings"] });
  const send = async (text: string, history: AiMessage[], ctx: SessionNoteContext) =>
    aiMessageWithTurnNotes(aiMessageFromText(AiRole.USER, text), history, await composeNotes(NOTE_SOURCES, ctx));

  test("is one note that tells each fact once: a repo of the project and of git is one entry", async () => {
    const notes = await composeNotes(NOTE_SOURCES, bound());
    expect(notes.map((entry) => entry.name)).toEqual([NoteName.SystemReminder]);
    expect(keys(notes)).toEqual(["session_id", "time", "running_subagents", "folders", "folders_rule", "project", "repos", "environment", "git_snapshot"]);
    expect(notes[0]!.text.match(/path: \/r\/api/g)).toHaveLength(1);
    expect(notes[0]!.text).toContain("branch: feat-x");
    expect(notes[0]!.text).not.toContain("branch: main\n    remotes");
  });

  test("the next message repeats only the time and the sub-agents", async () => {
    const first = await send("start", [], bound());
    const second = await send("again", [first], bound());
    expect((second.content[0] as { text: string }).text).toBe('<note name="system_reminder">\ntime: "1970-01-01T00:00:00.000Z"\nrunning_subagents: []\n</note>');
  });

  test("tells the running sub-agents, then the empty list that replaces them", async () => {
    const active = [{ session_id: "child", agent: "builder", turn_id: "turn", state: SessionTurnState.Running }];
    const first = await send("start", [], context({ runningChildren: async () => active }));
    expect((first.content[0] as { text: string }).text).toContain("  - session_id: child\n    agent: builder\n    state: running");
    const message = await send("continue", [first], context({ runningChildren: async () => [] }));
    const prompt = continuedConversationPrompt({ turn: { messages: [message] } } as unknown as AiAgentContext);
    expect(prompt).toContain("running_subagents: []");
    expect(prompt).not.toContain("session_id: child");
  });

  test("redacts a value before YAML escapes it", async () => {
    const odd = 'quo"ted';
    const [reminder] = await composeNotes(NOTE_SOURCES, context({ session: { id: odd } as SessionNoteContext["session"], redact: (text) => text.replace(odd, "[redacted]") }));
    expect(reminder!.text).not.toContain("quo");
    expect(reminder!.text).toContain("[redacted]");
  });

  test("is redacted as a whole", async () => {
    const [reminder] = await composeNotes(NOTE_SOURCES, context({ redact: (text) => text.replace("sess-1", "[redacted]") }));
    expect(reminder!.text).toContain(`session_id: "[redacted]"`);
  });
});

describe("composeNotes", () => {
  test("skips a source that throws, keeps the others in order, and reports it", async () => {
    const skipped: [string, unknown][] = [];
    const sources = [source("a", async () => note("a")), source("bad", async () => { throw new Error("boom"); }), source("c", async () => note("c"))];
    const notes = await composeNotes(sources, context(), { onSkip: (name, error) => skipped.push([name, error]) });
    expect(keys(notes)).toEqual(["a", "c"]);
    expect(skipped.map(([name]) => name)).toEqual(["bad"]);
    expect((skipped[0]?.[1] as Error).message).toBe("boom");
  });

  test("skips a source that never resolves after its timeout", async () => {
    const skipped: string[] = [];
    const sources = [source("hang", () => new Promise<NoteSection | null>(() => undefined)), source("ok", async () => note("ok"))];
    const notes = await composeNotes(sources, context(), { timeoutMs: 10, onSkip: (name) => skipped.push(name) });
    expect(keys(notes)).toEqual(["ok"]);
    expect(skipped).toEqual(["hang"]);
  });
});
