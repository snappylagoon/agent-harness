import { afterEach, describe, expect, test } from "bun:test";
import { yamlText } from "@agent-harness/core";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { aiMessageWithTurnNotes } from "@agent-harness/agent/TurnNote";
import { AiRole } from "@agent-harness/core/Messages";
import type { AiMessage } from "@agent-harness/core/Messages";
import { GIT_NOTE_HEADER, forgetGitSnapshot, gitNote, gitSection, isSecretPath } from "@agent-harness/host/GitNote";
import { createGitReader } from "@agent-harness/host/GitReader";
import type { GitRepoState } from "@agent-harness/host/GitReader";
import type { SessionNoteContext } from "@agent-harness/host/Notes";
import { GitError } from "@agent-harness/plugin-projects";


const repo = (over: Partial<GitRepoState> = {}): GitRepoState => ({
  root: "/r/api",
  name: "api",
  branch: "main",
  head: "a".repeat(40),
  defaultBranch: "main",
  userName: "Ada",
  changes: [],
  commits: [{ sha: "b".repeat(40), subject: "first" }],
  viaMarker: false,
  ...over,
});

let counter = 0;
const context = (read: (path: string) => GitRepoState | null, over: Partial<SessionNoteContext> = {}): SessionNoteContext => ({
  session: { id: `s${(counter += 1)}` } as unknown as SessionNoteContext["session"],
  settings: {} as SessionNoteContext["settings"],
  folders: null,
  project: null,
  now: () => new Date(0),
  git: { read: async (path) => read(path), identity: async () => ({ name: null, email: null }) },
  workspace: "/r/api",
  redact: (text) => text,
  system: { platform: "linux", arch: "x64", osVersion: "t", shell: "bash", timeZone: "UTC" },
  ...over,
});
const user = (text: string): AiMessage => ({ role: AiRole.USER, content: [{ kind: "text", text }] }) as unknown as AiMessage;

const render = (repos: readonly GitRepoState[]): string => yamlText(gitSection(repos).fields);

describe("gitSection", () => {
  test("the facts of a repo, after the snapshot warning", () => {
    expect(gitSection([repo({ changes: [" M a.ts"] })]).fields).toEqual({
      git_snapshot: GIT_NOTE_HEADER,
      repos: [{ name: "api", path: "/r/api", branch: "main", default_branch: "main", user_name: "Ada", status: [" M a.ts"], recent_commits: ["bbbbbbb first"] }],
    });
  });

  test.each([
    ["branch", { branch: null }, " branch:"],
    ["default_branch", { defaultBranch: null }, "default_branch:"],
    ["user_name", { userName: null }, "user_name:"],
    ["recent_commits", { commits: [] }, "recent_commits:"],
    ["status when clean", { changes: [] }, "status:"],
  ] as const)("a null %s is left out", (_label, over, line) => {
    expect(render([repo(over)])).not.toContain(line);
  });

  test("status over the cap tells 20 lines and the rest as a count", () => {
    const status = Array.from({ length: 23 }, (_unused, index) => ` M f${index}.ts`);
    const text = render([repo({ changes: status })]);
    expect(text).toContain(" M f19.ts");
    expect(text).not.toContain(" M f20.ts");
    expect(text).toContain("... and 3 more");
  });

  test("a subject is cut at 100 characters and commits at 5", () => {
    const commits = Array.from({ length: 7 }, (_unused, index) => ({ sha: `${index}`.repeat(40), subject: "x".repeat(150) }));
    const text = render([repo({ commits })]);
    expect(text).toContain(`0000000 ${"x".repeat(100)}`);
    expect(text).not.toContain("x".repeat(101));
    expect(text).not.toContain("5555555");
  });

  test("secret paths are left out and do not count", () => {
    const text = render([repo({ changes: [" M .env", "?? deploy/server.pem", " M a.ts"] })]);
    expect(text).toContain(" M a.ts");
    expect(text).not.toContain(".env");
    expect(text).not.toContain(".pem");
  });
});

describe("isSecretPath", () => {
  test.each([
    [".env", true],
    [".env.local", true],
    ["a/b/server.pem", true],
    ["tls.key", true],
    ["id_rsa", true],
    ["id_ed25519.pub", true],
    ["cert.p12", true],
    ["credentials.json", true],
    ["credentials-prod.json", true],
    ["environment.ts", false],
    ["src/keyboard.ts", false],
    ["credentials.md", false],
  ] as const)("%s is %s", (path, secret) => {
    expect(isSecretPath(path)).toBe(secret);
  });
});

describe("the snapshot rule", () => {
  const turn = (state: GitRepoState, ctx: SessionNoteContext, history: readonly AiMessage[]) => {
    const state2 = state;
    const c = { ...ctx, git: { read: async () => state2, identity: async () => ({ name: null, email: null }) } };
    return gitNote(c).then((section) => aiMessageWithTurnNotes(user("hi"), history, { name: "system_reminder", text: yamlText(section!.fields).trimEnd(), idle: false, sections: { always: [], idle: [] } }));
  };

  test.each([
    ["the same branch and head with another status", repo({ changes: [" M a.ts"] }), 1],
    ["a new head", repo({ head: "c".repeat(40), commits: [{ sha: "c".repeat(40), subject: "second" }] }), 2],
    ["another branch", repo({ branch: "feature" }), 2],
  ] as const)("%s", async (_label, next, parts) => {
    const base = context(() => null);
    const first = await turn(repo(), base, []);
    expect(first.content.length).toBe(2);
    expect((await turn(next, base, [first])).content.length).toBe(parts);
  });
});

describe("which repos", () => {
  test("a reader that knows nothing gives no note", async () => {
    expect(await gitNote(context(() => null))).toBeNull();
  });

  test("a non-project session reads its working folder and given folders, one block per root", async () => {
    const asked: string[] = [];
    const ctx = context(
      (path) => {
        asked.push(path);
        return path === "/r/b" ? repo({ root: "/r/b", name: "b" }) : repo();
      },
      { folders: [{ path: "/r/b", access: "ask" }, { path: "/r/api", access: "ask" }] },
    );
    const note = await gitNote(ctx);
    expect(asked).toEqual(["/r/api", "/r/b", "/r/api"]);
    expect((note?.fields["repos"] as unknown[]).length).toBe(2);
  });

  test("a project session reads the repo paths, or the task folder worktrees when one is active", async () => {
    const dir = mkdtempSync(join(tmpdir(), "gn-proj-"));
    try {
      mkdirSync(join(dir, "task", "api"), { recursive: true });
      const binding = (workspace: string | null) =>
        ({ folder: workspace === null ? dir : join(dir, "task"), workspace, repos: [{ name: "api", path: "/linked/api" }] }) as unknown as SessionNoteContext["project"];
      for (const [workspace, expected] of [[null, "/linked/api"], ["task", join(dir, "task", "api")]] as const) {
        const asked: string[] = [];
        await gitNote(context((path) => (asked.push(path), repo()), { project: binding(workspace), workspace: null }));
        expect(asked).toEqual([expected]);
      }
    } finally {
      rmSync(dir, { recursive: true, force: true, maxRetries: 3 });
    }
  });
});

describe("the real reader on a temp repo", () => {
  const dirs: string[] = [];
  const nullDevice = process.platform === "win32" ? "NUL" : "/dev/null";
  const env = { ...process.env, GIT_CONFIG_GLOBAL: nullDevice, GIT_CONFIG_SYSTEM: nullDevice, GIT_CONFIG_NOSYSTEM: "1" };
  const git = (cwd: string, ...args: string[]) => execFileSync("git", ["-c", "user.name=Ada", "-c", "user.email=a@x.test", "-c", "commit.gpgsign=false", ...args], { cwd, env, stdio: "pipe" });
  const make = () => {
    const dir = mkdtempSync(join(tmpdir(), "gn-repo-"));
    dirs.push(dir);
    git(dir, "init", "-b", "main");
    writeFileSync(join(dir, "a.txt"), "1");
    git(dir, "add", ".");
    git(dir, "commit", "-m", "first commit");
    return dir;
  };
  const reader = () => {
    const saved = { g: process.env.GIT_CONFIG_GLOBAL, s: process.env.GIT_CONFIG_SYSTEM };
    process.env.GIT_CONFIG_GLOBAL = nullDevice;
    process.env.GIT_CONFIG_SYSTEM = nullDevice;
    return {
      reader: createGitReader(),
      restore: () => {
        for (const [key, value] of [["GIT_CONFIG_GLOBAL", saved.g], ["GIT_CONFIG_SYSTEM", saved.s]] as const) {
          if (value === undefined) delete process.env[key];
          else process.env[key] = value;
        }
      },
    };
  };

  afterEach(() => {
    for (const dir of dirs.splice(0)) {
      try {
        rmSync(dir, { recursive: true, force: true, maxRetries: 3 });
      } catch {
      }
    }
  });

  test("branch and commits are told; a commit re-tells, a file edit does not", async () => {
    const dir = make();
    const { reader: real, restore } = reader();
    try {
      const ctx = { ...context(() => null, { workspace: dir }), git: real };
      const first = await gitNote(ctx);
      expect(yamlText(first!.fields)).toContain("branch: main");
      expect(yamlText(first!.fields)).toContain("first commit");
      writeFileSync(join(dir, "a.txt"), "2");
      expect(yamlText((await gitNote(ctx))!.fields)).toBe(yamlText(first!.fields));
      git(dir, "commit", "-am", "second commit");
      const third = await gitNote(ctx);
      expect(yamlText(third!.fields)).not.toBe(yamlText(first!.fields));
      expect(yamlText(third!.fields)).toContain("second commit");
    } finally {
      restore();
      forgetGitSnapshot(String(0));
    }
  });

  test("a folder that is no repo gives null", async () => {
    const dir = mkdtempSync(join(tmpdir(), "gn-none-"));
    dirs.push(dir);
    const { reader: real, restore } = reader();
    try {
      expect(await real.read(dir)).toBeNull();
    } finally {
      restore();
    }
  });

  test("git that cannot run still gives the branch from the .git files", async () => {
    const dir = make();
    const broken = createGitReader({
      run: () => {
        throw new GitError("git failed: not found", []);
      },
    });
    const state = await broken.read(dir);
    expect(state).toMatchObject({ branch: "main", head: null, changes: [], commits: [], viaMarker: true });
  });
});

test("a concurrent wave shares the entire repo inspection and a later read refreshes", async () => {
  let starts = 0;
  const reader = createGitReader({ run: async (args) => {
    if (args.includes("--show-toplevel")) starts++;
    return "repo";
  } });
  await Promise.all(Array.from({ length: 9 }, () => reader.read("repo")));
  expect(starts).toBe(1);
  await reader.read("repo");
  expect(starts).toBe(2);
});

test("the repo inspection deadline aborts queued Git work", async () => {
  let canceled = false;
  const reader = createGitReader({ timeoutMs: 20, run: (_, __, options) => new Promise((_, reject) => {
    options!.signal!.addEventListener("abort", () => { canceled = true; reject(new Error("aborted")); });
  }) });
  await reader.read("deadline-fixture");
  expect(canceled).toBe(true);
});
