import { describe, expect, test } from "bun:test";

import { AiErrorCode, TerminalCwdSource } from "@agent-harness/core";
import { resolveTerminalCwd } from "@agent-harness/host/terminals/Cwd";
import type { CwdDeps } from "@agent-harness/host/terminals/Cwd";

// `resolveTerminalCwd` is one function with five rows (explicit, session, project, first folder the session reaches, the base), refused outside the granted roots.

type World = { session?: string; project?: string; folders?: string[]; base: string; made?: string[]; fail?: boolean };

const deps = (platform: NodeJS.Platform, world: World): CwdDeps => ({
  platform,
  sessionFolder: async () => world.session ?? null,
  projectFolder: async () => world.project ?? null,
  sessionFolders: async () => world.folders ?? [],
  workspacesBase: world.base,
  ensureFolder: (path) => {
    if (world.fail === true) {
      throw new Error("it is a file");
    }
    world.made?.push(path);
  },
});

const WIN = { session: "C:\\Users\\me\\Documents\\Agent Harness\\s1", project: "D:\\code\\proj", folders: ["E:\\work", "\\\\server\\share\\team"], base: "C:\\Users\\me\\Documents\\Agent Harness" };
const POSIX = { session: "/home/me/ah/s1", project: "/home/me/code/proj", folders: ["/srv/work"], base: "/home/me/ah" };

type Row = [string, NodeJS.Platform, World, { cwd?: string; sessionId?: string; projectId?: string }, { cwd: string; source: TerminalCwdSource } | { code: string }];

const rows: Row[] = [
  ["explicit inside the chat folder", "win32", WIN, { cwd: "C:\\Users\\me\\Documents\\Agent Harness\\s1\\sub", sessionId: "s" }, { cwd: "C:\\Users\\me\\Documents\\Agent Harness\\s1\\sub", source: TerminalCwdSource.Explicit }],
  ["explicit with forward slashes and another case", "win32", WIN, { cwd: "e:/Work/App" }, { cwd: "e:/Work/App", source: TerminalCwdSource.Explicit }],
  ["explicit inside a UNC workspace folder", "win32", WIN, { cwd: "\\\\SERVER\\share\\team\\a" }, { cwd: "\\\\SERVER\\share\\team\\a", source: TerminalCwdSource.Explicit }],
  ["explicit as a long path", "win32", WIN, { cwd: "\\\\?\\E:\\work\\deep" }, { cwd: "\\\\?\\E:\\work\\deep", source: TerminalCwdSource.Explicit }],
  ["explicit outside every granted root", "win32", WIN, { cwd: "C:\\Windows\\System32" }, { code: AiErrorCode.TerminalCwdInvalid }],
  ["explicit that only shares a name prefix with a root", "win32", WIN, { cwd: "E:\\work-other" }, { code: AiErrorCode.TerminalCwdInvalid }],
  ["explicit that climbs out of a root", "win32", WIN, { cwd: "E:\\work\\..\\secret" }, { code: AiErrorCode.TerminalCwdInvalid }],
  ["explicit that is relative", "win32", WIN, { cwd: "work" }, { code: AiErrorCode.TerminalCwdInvalid }],
  ["the chat folder", "win32", WIN, { sessionId: "s" }, { cwd: WIN.session, source: TerminalCwdSource.Session }],
  ["the project folder when the chat has none", "win32", { ...WIN, session: undefined }, { sessionId: "s" }, { cwd: WIN.project, source: TerminalCwdSource.Project }],
  ["the first workspace folder", "win32", { ...WIN, session: undefined, project: undefined }, {}, { cwd: "E:\\work", source: TerminalCwdSource.Default }],
  ["the workspaces base", "win32", { ...WIN, session: undefined, project: undefined, folders: [] }, {}, { cwd: WIN.base, source: TerminalCwdSource.Default }],
  ["explicit on posix", "linux", POSIX, { cwd: "/srv/work/a" }, { cwd: "/srv/work/a", source: TerminalCwdSource.Explicit }],
  ["explicit outside on posix", "linux", POSIX, { cwd: "/etc" }, { code: AiErrorCode.TerminalCwdInvalid }],
  ["case matters on posix", "linux", POSIX, { cwd: "/SRV/work" }, { code: AiErrorCode.TerminalCwdInvalid }],
  ["the chat folder on posix", "linux", POSIX, { sessionId: "s" }, { cwd: POSIX.session, source: TerminalCwdSource.Session }],
];

describe("resolveTerminalCwd", () => {
  test.each(rows)("%s", async (_name, platform, world, input, expected) => {
    const made: string[] = [];
    const run = resolveTerminalCwd(input, deps(platform, { ...world, made }));
    if ("code" in expected) {
      await expect(run).rejects.toMatchObject({ code: expected.code });
      expect(made).toEqual([]);
      return;
    }
    expect(await run).toEqual(expected);
    // the folder is made when it is missing
    expect(made).toEqual([expected.cwd]);
  });

  test("something that is not a folder is refused", async () => {
    await expect(resolveTerminalCwd({}, deps("linux", { ...POSIX, fail: true }))).rejects.toMatchObject({ code: AiErrorCode.TerminalCwdInvalid });
  });
});
