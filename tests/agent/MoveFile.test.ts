import { afterAll, beforeEach, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { builtinTools } from "@agent-harness/agent/tools/Builtin";
import { AiToolInvocationSchema, aiToolListOf } from "@agent-harness/agent/tools/Contract";
import type { AiToolOutcome } from "@agent-harness/agent/tools/Contract";
import { sessionWorkspaces } from "@agent-harness/agent/tools/Workspaces";
import { WorkspaceAccess } from "@agent-harness/agent/tools/Workspaces";
import { inFullFolder } from "@agent-harness/agent/tools/WorkspaceFolders";

import { FILES } from "../support/FileTools";

// `move_file`: a move or a rename inside the folders the file tools reach, never replacing anything.

const SESSION = "22222222-2222-4222-8222-222222222222";
const base = mkdtempSync(join(tmpdir(), "ah-move-"));
const root = join(base, "work");
const work = join(root, SESSION);
const given = join(base, "given");
const outside = join(base, "outside");

beforeEach(() => {
  for (const name of ["work", "given", "outside"]) {
    rmSync(join(base, name), { recursive: true, force: true });
  }
  mkdirSync(work, { recursive: true });
  mkdirSync(given, { recursive: true });
  mkdirSync(outside, { recursive: true });
  writeFileSync(join(work, "a.txt"), "A");
  writeFileSync(join(work, ".env"), "TOKEN=1");
  mkdirSync(join(work, "dir"));
  writeFileSync(join(work, "dir", "b.txt"), "B");
  writeFileSync(join(given, "g.txt"), "G");
  writeFileSync(join(outside, "o.txt"), "O");
});
afterAll(() => rmSync(base, { recursive: true, force: true }));

const runtime = () => builtinTools(sessionWorkspaces({ option: root, fallback: "unused" }), { tools: FILES, folders: () => [{ path: given, access: WorkspaceAccess.Ask }] });
async function move(from: string, to: string): Promise<string> {
  const outcome: AiToolOutcome = await runtime().invoke(AiToolInvocationSchema.parse({ callId: "c", tool: "move_file", input: { from, to }, enabled: aiToolListOf(["move_file"]), conversationId: SESSION.replaceAll("-", "") }));
  return outcome.kind === "completed" ? outcome.output : outcome.kind === "failed" ? `${outcome.error.code}: ${outcome.error.message}` : outcome.kind;
}

describe("move_file", () => {
  test("moves a file into a new folder, creating it", async () => {
    expect(await move("a.txt", "sorted/text/a.txt")).toBe("moved a.txt to sorted/text/a.txt");
    expect(existsSync(join(work, "a.txt"))).toBe(false);
    expect(readFileSync(join(work, "sorted", "text", "a.txt"), "utf-8")).toBe("A");
  });

  test("moves a folder with what is in it, and renames", async () => {
    expect(await move("dir", "renamed")).toContain("moved dir to renamed");
    expect(readFileSync(join(work, "renamed", "b.txt"), "utf-8")).toBe("B");
  });

  test("moves between the working folder and a given folder by absolute path", async () => {
    expect(await move("a.txt", join(given, "a.txt"))).toContain("a.txt");
    expect(existsSync(join(given, "a.txt"))).toBe(true);
  });

  test.each([
    ["a missing source", "nope.txt", "x.txt", "not_found"],
    ["an existing destination (nothing is replaced)", "a.txt", "dir/b.txt", "exists"],
    ["a source outside the folders", join(outside, "o.txt"), "o.txt", "outside_root"],
    ["a destination outside the folders", "a.txt", join(outside, "a.txt"), "outside_root"],
    ["a file of secrets", ".env", "env.txt", "secret_path"],
    ["a folder into itself", "dir", "dir/inner", "into_itself"],
    ["the working folder itself", work, "elsewhere", "is_root"],
  ])("refuses %s", async (_name, from, to, code) => {
    expect(await move(from, to)).toStartWith(`${code}:`);
    expect(existsSync(join(work, "a.txt"))).toBe(true);
  });

  test("it is asked about unless both ends are in a folder given with full access", () => {
    const folders = [{ path: given, access: WorkspaceAccess.Full }];
    expect(inFullFolder(folders, join(given, "x")) && inFullFolder(folders, join(given, "y"))).toBe(true);
    expect(inFullFolder(folders, join(given, "x")) && inFullFolder(folders, "y")).toBe(false);
  });
});
