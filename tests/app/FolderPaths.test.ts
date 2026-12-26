import { describe, expect, test } from "bun:test";

import {
  LinkScopeKind,
  PathEventType,
  PathPhase,
  isInside,
  linkPath,
  linkPaths,
  outcomeOfError,
  pathsIn,
  pathsToCheck,
  reduceNotices,
  undoPath,
  visibleNotices,
} from "@agent-harness/app/features/chat/FolderPaths";
import type { FolderLinker, LinkScope, Outcome, PathEvent, PathNotices, UndoRef } from "@agent-harness/app/features/chat/FolderPaths";


const DOWNLOADS = String.raw`C:\Users\U005345\Downloads`;
const PICTURES = String.raw`C:\Users\U005345\Pictures`;
const WORKSPACE: LinkScope = { kind: LinkScopeKind.Workspace };
const PROJECT: LinkScope = { kind: LinkScopeKind.Project, projectId: "p1" };

describe("the Windows folder paths in a text", () => {
  test.each<[string, string, string[]]>([
    ["the two quoted paths of the example", `please identify all of the pictures in this folder "${DOWNLOADS}" and move them into the images folder "${PICTURES}"`, [DOWNLOADS, PICTURES]],
    ["a bare path ends at the space", `look in ${DOWNLOADS} now`, [DOWNLOADS]],
    ["a sentence's full stop and comma are not part of it", `see ${DOWNLOADS}. Or ${PICTURES}, please`, [DOWNLOADS, PICTURES]],
    ["a quoted path may hold spaces", String.raw`open 'C:\Program Files\My App' please`, [String.raw`C:\Program Files\My App`]],
    ["a closing separator is dropped", String.raw`in C:\Work\repo\ ok`, [String.raw`C:\Work\repo`]],
    ["forward slashes", "in C:/Work/repo", ["C:/Work/repo"]],
    ["a UNC share folder", String.raw`on \\server\share\photos`, [String.raw`\\server\share\photos`]],
    ["the same path twice, in another case, once", `${DOWNLOADS} and ${DOWNLOADS.toLowerCase()}`, [DOWNLOADS]],
    ["a file path is still a candidate: the host decides", String.raw`read C:\Work\notes.txt`, [String.raw`C:\Work\notes.txt`]],
    ["a drive root is never given", String.raw`format C:\ now`, []],
    ["a url is not a path", "see https://example.com/a/b and http://x/y", []],
    ["a relative path is not detected", String.raw`in ..\Downloads or Downloads\x`, []],
    ["a posix path is not detected", "in /home/me/pictures", []],
    ["no path", "hello", []],
  ])("%s", (_name, text, expected) => {
    expect(pathsIn(text)).toEqual(expected);
  });

  test.each<[string, string, string, boolean]>([
    ["the folder itself, other case and slashes", "c:/users/u005345/downloads/", DOWNLOADS, true],
    ["a folder inside it", String.raw`C:\Users\U005345\Downloads\old`, DOWNLOADS, true],
    ["a sibling that starts with the same letters", String.raw`C:\Users\U005345\Downloads2`, DOWNLOADS, false],
    ["its parent", String.raw`C:\Users\U005345`, DOWNLOADS, false],
  ])("is inside: %s", (_name, path, folder, inside) => {
    expect(isInside(path, folder)).toBe(inside);
  });
});

const added: Outcome = { phase: PathPhase.Added, undo: { scope: WORKSPACE, path: DOWNLOADS } };
const run = (events: readonly PathEvent[], from: PathNotices = []): PathNotices => events.reduce(reduceNotices, from);
const phases = (notices: PathNotices): string[] => notices.map((notice) => `${notice.phase}${notice.dismissed ? "/dismissed" : ""}`);
const at = (path: string) => ({ path });

describe("the machine of a path", () => {
  test.each<[string, PathEvent[], string[]]>([
    ["detected", [{ type: PathEventType.Detected, ...at(DOWNLOADS) }], ["detected"]],
    ["checking", [{ type: PathEventType.Detected, ...at(DOWNLOADS) }, { type: PathEventType.Started, ...at(DOWNLOADS) }], ["checking"]],
    ["added: shown, with its way back", [{ type: PathEventType.Detected, ...at(DOWNLOADS) }, { type: PathEventType.Started, ...at(DOWNLOADS) }, { type: PathEventType.Settled, ...at(DOWNLOADS), outcome: added }], ["added"]],
    ["refused: shown", [{ type: PathEventType.Detected, ...at(DOWNLOADS) }, { type: PathEventType.Started, ...at(DOWNLOADS) }, { type: PathEventType.Settled, ...at(DOWNLOADS), outcome: { phase: PathPhase.Refused, message: "no" } }], ["refused"]],
    ["already linked: not shown", [{ type: PathEventType.Detected, ...at(DOWNLOADS) }, { type: PathEventType.Started, ...at(DOWNLOADS) }, { type: PathEventType.Settled, ...at(DOWNLOADS), outcome: { phase: PathPhase.AlreadyLinked } }], ["already_linked/dismissed"]],
    ["not a folder: not shown", [{ type: PathEventType.Detected, ...at(DOWNLOADS) }, { type: PathEventType.Started, ...at(DOWNLOADS) }, { type: PathEventType.Settled, ...at(DOWNLOADS), outcome: { phase: PathPhase.NotAFolder } }], ["not_a_folder/dismissed"]],
    ["an outcome nobody is waiting for is stale", [{ type: PathEventType.Detected, ...at(DOWNLOADS) }, { type: PathEventType.Settled, ...at(DOWNLOADS), outcome: added }], ["detected"]],
    ["an outcome after a reset is stale", [{ type: PathEventType.Detected, ...at(DOWNLOADS) }, { type: PathEventType.Started, ...at(DOWNLOADS) }, { type: PathEventType.Reset }, { type: PathEventType.Settled, ...at(DOWNLOADS), outcome: added }], []],
    ["the same path in another case is one entry", [{ type: PathEventType.Detected, ...at(DOWNLOADS) }, { type: PathEventType.Detected, ...at(DOWNLOADS.toLowerCase()) }], ["detected"]],
    ["dismissed", [{ type: PathEventType.Detected, ...at(DOWNLOADS) }, { type: PathEventType.Started, ...at(DOWNLOADS) }, { type: PathEventType.Settled, ...at(DOWNLOADS), outcome: added }, { type: PathEventType.Dismissed, ...at(DOWNLOADS) }], ["added/dismissed"]],
    ["undone", [{ type: PathEventType.Detected, ...at(DOWNLOADS) }, { type: PathEventType.Started, ...at(DOWNLOADS) }, { type: PathEventType.Settled, ...at(DOWNLOADS), outcome: added }, { type: PathEventType.Undone, ...at(DOWNLOADS) }], ["undone/dismissed"]],
    ["a failed undo keeps the folder added", [{ type: PathEventType.Detected, ...at(DOWNLOADS) }, { type: PathEventType.Started, ...at(DOWNLOADS) }, { type: PathEventType.Settled, ...at(DOWNLOADS), outcome: added }, { type: PathEventType.UndoFailed, ...at(DOWNLOADS), message: "x" }], ["added"]],
    ["pasted again after an undo: asked anew", [{ type: PathEventType.Detected, ...at(DOWNLOADS) }, { type: PathEventType.Started, ...at(DOWNLOADS) }, { type: PathEventType.Settled, ...at(DOWNLOADS), outcome: added }, { type: PathEventType.Undone, ...at(DOWNLOADS) }, { type: PathEventType.Detected, ...at(DOWNLOADS) }], ["detected"]],
    ["an undo of what is not added changes nothing", [{ type: PathEventType.Detected, ...at(DOWNLOADS) }, { type: PathEventType.Undone, ...at(DOWNLOADS) }], ["detected"]],
  ])("%s", (_name, events, expected) => {
    expect(phases(run(events))).toEqual(expected);
  });

  test("only an added folder and a refusal are drawn, until closed", () => {
    const settle = (path: string, outcome: Outcome): PathEvent[] => [{ type: PathEventType.Detected, path }, { type: PathEventType.Started, path }, { type: PathEventType.Settled, path, outcome }];
    const all = run([...settle(DOWNLOADS, added), ...settle(PICTURES, { phase: PathPhase.Refused, message: "keys" }), ...settle("C:\\a", { phase: PathPhase.NotAFolder })]);
    expect(visibleNotices(all).map((notice) => notice.phase)).toEqual([PathPhase.Added, PathPhase.Refused]);
    expect(visibleNotices(run([{ type: PathEventType.Dismissed, path: DOWNLOADS }], all)).map((notice) => notice.phase)).toEqual([PathPhase.Refused]);
  });

  test("the message being sent does not give a folder back that was taken out; a paste does", () => {
    const undone = run([{ type: PathEventType.Detected, ...at(DOWNLOADS) }, { type: PathEventType.Started, ...at(DOWNLOADS) }, { type: PathEventType.Settled, ...at(DOWNLOADS), outcome: added }, { type: PathEventType.Undone, ...at(DOWNLOADS) }]);
    expect(pathsToCheck(undone, `in ${DOWNLOADS} and ${PICTURES}`, false)).toEqual([PICTURES]);
    expect(pathsToCheck(undone, `in ${DOWNLOADS} and ${PICTURES}`, true)).toEqual([DOWNLOADS, PICTURES]);
  });
});

describe("inspecting before asking to add", () => {
  const inspection = { path: DOWNLOADS, kind: "git" as const, name: "Downloads", gitRoot: DOWNLOADS, branch: "main", alreadyLinked: false };
  test("inspection only produces a suggestion; explicit Add starts the write", () => {
    const noticed = run([{ type: PathEventType.Detected, path: DOWNLOADS }, { type: PathEventType.Started, path: DOWNLOADS }, { type: PathEventType.Inspected, path: DOWNLOADS, inspection }]);
    expect(noticed[0]).toMatchObject({ phase: PathPhase.Suggested, inspection });
    expect(visibleNotices(noticed)).toHaveLength(1);
    expect(run([{ type: PathEventType.AddStarted, path: DOWNLOADS }], noticed)[0]?.phase).toBe(PathPhase.Adding);
  });
  test("covered paths are hidden and declined paths stay suppressed", () => {
    const covered = run([{ type: PathEventType.Detected, path: DOWNLOADS }, { type: PathEventType.Started, path: DOWNLOADS }, { type: PathEventType.Inspected, path: DOWNLOADS, inspection: { ...inspection, alreadyLinked: true } }]);
    expect(visibleNotices(covered)).toHaveLength(0);
    const declined = run([{ type: PathEventType.Detected, path: DOWNLOADS }, { type: PathEventType.Started, path: DOWNLOADS }, { type: PathEventType.Inspected, path: DOWNLOADS, inspection }, { type: PathEventType.Dismissed, path: DOWNLOADS }]);
    expect(pathsToCheck(declined, DOWNLOADS, true)).toEqual([]);
  });
  test("a child of a suggested project folder stays silent", () => {
    const suggested = run([{ type: PathEventType.Detected, path: DOWNLOADS }, { type: PathEventType.Started, path: DOWNLOADS }, { type: PathEventType.Inspected, path: DOWNLOADS, inspection }]);
    expect(pathsToCheck(suggested, String.raw`"${DOWNLOADS}\child"`, true)).toEqual([]);
    expect(pathsToCheck([], String.raw`"${DOWNLOADS}" and "${DOWNLOADS}\child"`, true)).toEqual([DOWNLOADS]);
  });
  test("a deeper typed path replaces a pending prefix inspection", () => {
    const checking = run([{ type: PathEventType.Detected, path: DOWNLOADS }, { type: PathEventType.Started, path: DOWNLOADS }]);
    expect(pathsToCheck(checking, String.raw`"${DOWNLOADS}\child"`, true)).toEqual([String.raw`${DOWNLOADS}\child`]);
    expect(run([{ type: PathEventType.Pruned, path: DOWNLOADS }], checking)).toEqual([]);
  });
  test("an add refusal retains its inspected path for a direct retry", () => {
    const failed = run([{ type: PathEventType.Detected, path: DOWNLOADS }, { type: PathEventType.Started, path: DOWNLOADS }, { type: PathEventType.Inspected, path: DOWNLOADS, inspection }, { type: PathEventType.AddStarted, path: DOWNLOADS }, { type: PathEventType.Settled, path: DOWNLOADS, outcome: { phase: PathPhase.Refused, message: "busy" } }]);
    expect(failed[0]).toMatchObject({ phase: PathPhase.Refused, inspection, message: "busy" });
    expect(run([{ type: PathEventType.AddStarted, path: DOWNLOADS }], failed)[0]?.phase).toBe(PathPhase.Adding);
  });
});

function fakeLinker(reachable: string[], refuse: Record<string, { code: string; message: string }> = {}): FolderLinker & { readonly calls: string[] } {
  const calls: string[] = [];
  return {
    calls,
    linked: async () => reachable,
    inspect: async (_scope, path) => ({ path, kind: "folder", name: path, gitRoot: null, branch: null, alreadyLinked: reachable.some((folder) => isInside(path, folder)) }),
    async add(scope, path): Promise<UndoRef> {
      calls.push(`add ${path}`);
      const refused = refuse[path];
      if (refused !== undefined) throw Object.assign(new Error(refused.message), { code: refused.code });
      reachable.push(path);
      return scope.kind === LinkScopeKind.Project ? { scope, path, repoId: "r1" } : { scope, path };
    },
    async remove(undo) {
      calls.push(`remove ${undo.path}`);
    },
  };
}

describe("giving a path", () => {
  const notAFolder = { code: "workspace_folder_invalid", message: "'C:\\x' is not a folder that exists" };
  test.each<[string, string[], Record<string, { code: string; message: string }>, LinkScope, string, string, string[]]>([
    ["a folder not reachable yet is added", [], {}, WORKSPACE, DOWNLOADS, PathPhase.Added, [`add ${DOWNLOADS}`]],
    ["a project gets the folder as a repo", [], {}, PROJECT, DOWNLOADS, PathPhase.Added, [`add ${DOWNLOADS}`]],
    ["a folder reachable already is not added again", [DOWNLOADS], {}, WORKSPACE, DOWNLOADS, PathPhase.AlreadyLinked, []],
    ["a folder inside a reachable one is reachable", [DOWNLOADS], {}, WORKSPACE, `${DOWNLOADS}\\old`, PathPhase.AlreadyLinked, []],
    ["the host says it is not a folder", [], { "C:\\x": notAFolder }, WORKSPACE, "C:\\x", PathPhase.NotAFolder, ["add C:\\x"]],
    ["the project holds it already", [], { "C:\\x": { code: "project_repo_duplicate", message: "dup" } }, PROJECT, "C:\\x", PathPhase.AlreadyLinked, ["add C:\\x"]],
    ["the host refuses it for another reason (keys): said", [], { "C:\\x": { code: "workspace_folder_invalid", message: "'C:\\x' holds keys or credentials by its name" } }, WORKSPACE, "C:\\x", PathPhase.Refused, ["add C:\\x"]],
    ["the host cannot take folders: said", [], { "C:\\x": { code: "workspace_folders_not_configured", message: "no list" } }, WORKSPACE, "C:\\x", PathPhase.Refused, ["add C:\\x"]],
  ])("%s", async (_name, reachable, refuse, scope, path, phase, calls) => {
    const linker = fakeLinker([...reachable], refuse);
    const events: PathEvent[] = [{ type: PathEventType.Detected, path }];
    const outcome = await linkPath(linker, scope, path, (event) => events.push(event));
    expect(outcome.phase as string).toBe(phase);
    expect(linker.calls).toEqual(calls);
    expect(phases(run(events))[0]).toStartWith(phase);
  });

  test("the paths of the example are given in turn, and a second one inside the first is already reachable", async () => {
    const linker = fakeLinker([]);
    const events: PathEvent[] = [];
    await linkPaths(linker, WORKSPACE, [DOWNLOADS, PICTURES, `${DOWNLOADS}\\old`], (event) => events.push(event));
    expect(linker.calls).toEqual([`add ${DOWNLOADS}`, `add ${PICTURES}`]);
    expect(phases(run(events))).toEqual(["added", "added", "already_linked/dismissed"]);
  });

  test("an undo takes the folder back; a failure is said and the folder stays added", async () => {
    const linker = fakeLinker([]);
    const events: PathEvent[] = [];
    await linkPaths(linker, PROJECT, [DOWNLOADS], (event) => events.push(event));
    const [notice] = run(events);
    await undoPath(linker, (notice as Extract<typeof notice, { phase: "added" }>).undo, (event) => events.push(event));
    expect(linker.calls).toContain(`remove ${DOWNLOADS}`);
    expect(phases(run(events))).toEqual(["undone/dismissed"]);

    const failing: FolderLinker = { ...linker, remove: async () => { throw new Error("busy"); } };
    const more: PathEvent[] = [];
    await linkPaths(failing, WORKSPACE, [PICTURES], (event) => more.push(event));
    await undoPath(failing, { scope: WORKSPACE, path: PICTURES }, (event) => more.push(event));
    const [stayed] = run(more);
    expect(stayed).toMatchObject({ phase: PathPhase.Added, problem: "busy" });
  });

  test("an error with no code or message is a refusal with words", () => {
    expect(outcomeOfError(null)).toEqual({ phase: PathPhase.Refused, message: "The folder could not be added." });
  });
});
