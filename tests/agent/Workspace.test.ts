import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

import { builtinTools } from "@agent-harness/agent/tools/Builtin";
import { replaceFile } from "@agent-harness/agent/tools/EditFile";
import { BuiltinTool, DEFAULT_BUILTIN_TOOLS } from "@agent-harness/agent/tools/BuiltinNames";
import { AiToolAccess, AiToolApproval, AiToolInvocationSchema, aiToolListEverything, aiToolListOf } from "@agent-harness/agent/tools/Contract";
import type { AiToolOutcome } from "@agent-harness/agent/tools/Contract";
import type { LocalRuntime } from "@agent-harness/agent/tools/Local";
import { WORKSPACES_ENV, projectFolder, sessionWorkspaces, workspaceBase, toolCallContext } from "@agent-harness/agent/tools/Workspaces";

import { FILES } from "../support/FileTools";

const A = "11111111-1111-4111-8111-111111111111";
const B = "22222222-2222-4222-8222-222222222222";
const hex = (id: string): string => id.replaceAll("-", "");

let base: string;

beforeEach(() => {
  base = mkdtempSync(join(tmpdir(), "ah-workspaces-"));
});
afterEach(() => {
  rmSync(base, { recursive: true, force: true });
});

async function call(runtime: LocalRuntime, tool: string, input: Record<string, unknown>, session: string | null = A): Promise<AiToolOutcome> {
  return await runtime.invoke(
    AiToolInvocationSchema.parse({ callId: "c1", tool, input, enabled: aiToolListOf([tool]), ...(session === null ? {} : { conversationId: hex(session) }) }),
  );
}

const textOf = (outcome: AiToolOutcome): string => (outcome.kind === "completed" ? outcome.output : outcome.kind === "failed" ? `${outcome.error.code}: ${outcome.error.message}` : "");
const codeOf = (outcome: AiToolOutcome): string => (outcome.kind === "failed" ? outcome.error.code : outcome.kind);

describe("a working folder per session", () => {
  test("the default tool set is exactly bash; the file tools, http_get and current_time are served only when listed", async () => {
    const names = async (runtime: LocalRuntime): Promise<string[]> => (await runtime.tools(aiToolListEverything())).map((spec) => spec.tool.name).sort();
    expect(await names(builtinTools(base))).toEqual(["bash"]);
    expect(DEFAULT_BUILTIN_TOOLS.map(String)).toEqual(["bash"]);
    expect(await names(builtinTools(base, { tools: FILES }))).toEqual(["file_read", "file_write", "glob", "grep", "http_get", "move_file"]);
    expect(await names(builtinTools(base, { tools: [BuiltinTool.CurrentTime, BuiltinTool.FileRead] }))).toEqual(["current_time", "file_read"]);
  });

  test("two sessions get two folders under the base, made on first use", async () => {
    const runtime = builtinTools(sessionWorkspaces({ option: base, fallback: "unused" }), { tools: FILES });
    expect(existsSync(join(base, A))).toBe(false);
    expect(textOf(await call(runtime, "file_write", { op: "write", path: "a.txt", content: "one" }, A))).toContain("wrote 3");
    expect(textOf(await call(runtime, "file_write", { op: "write", path: "a.txt", content: "two" }, B))).toContain("wrote 3");
    expect(readFileSync(join(base, A, "a.txt"), "utf8")).toBe("one");
    expect(readFileSync(join(base, B, "a.txt"), "utf8")).toBe("two");
    // a call outside a session works in `shared`
    await call(runtime, "file_write", { op: "write", path: "n.txt", content: "x" }, null);
    expect(existsSync(join(base, "shared", "n.txt"))).toBe(true);
  });

  test("a fixed root is the library form: one folder, and it is not created", async () => {
    const root = join(base, "fixed");
    const runtime = builtinTools(root, { tools: FILES });
    expect(codeOf(await call(runtime, "file_read", { op: "list" }))).toBe("not_a_folder");
    expect(existsSync(root)).toBe(false);
    mkdirSync(root);
    writeFileSync(join(root, "f.txt"), "hi");
    expect(textOf(await call(runtime, "file_read", { op: "list" }, A))).toBe("f.txt");
    expect(textOf(await call(runtime, "file_read", { op: "list" }, B))).toBe("f.txt");
  });

  test("file_read op read of a folder refuses and says what to use instead", async () => {
    const root = join(base, "readfolder");
    mkdirSync(root);
    const runtime = builtinTools(root, { tools: FILES });
    expect(textOf(await call(runtime, "file_read", { op: "read", path: "." }, A))).toContain("not_a_file: '.' is not a file; it is a folder, use file_read op list");
  });

  test.each([
    ["override, then option, env and fallback", { option: "o", env: "e", fallback: "f" }, "ov", "ov"],
    ["the option before the environment", { option: "o", env: "e", fallback: "f" }, undefined, "o"],
    ["the environment before the fallback", { env: "e", fallback: "f" }, undefined, "e"],
    ["the fallback last", { fallback: "f" }, undefined, "f"],
  ])("base precedence: %s", (_name, sources, override, expected) => {
    const context = toolCallContext(hex(A));
    expect(workspaceBase(sources, context, override === undefined ? undefined : () => override)).toBe(join(process.cwd(), expected));
  });

  test("the folder is <base>/<session id>, and an id that is no folder name falls back to shared", () => {
    const resolver = sessionWorkspaces({ option: base, fallback: "f" });
    expect(resolver(toolCallContext(hex(A)))).toBe(join(base, A));
    expect(resolver(toolCallContext("../x"))).toBe(join(base, "shared"));
  });

  test("the environment variable name is the shared constant", () => {
    expect(WORKSPACES_ENV).toBe("AGENT_HARNESS_WORKSPACES_DIR");
  });
});

describe("the guard keeps every path inside the session's folder", () => {
  const windows = process.platform === "win32";
  const escapes = ["../x.txt", "sub/../../x.txt", "..", "../../../../etc/passwd", ...(windows ? ["C:\\Windows\\win.ini", "D:x", "\\\\server\\share\\x", "..\\x"] : ["/etc/passwd"])];

  test.each(escapes)("read, write, list, glob and grep refuse %s, naming the folder", async (path) => {
    const runtime = builtinTools(sessionWorkspaces({ option: base, fallback: "f" }), { tools: FILES });
    const refusals = [
      await call(runtime, "file_read", { op: "read", path }),
      await call(runtime, "file_write", { op: "write", path, content: "x" }),
      await call(runtime, "file_write", { op: "edit", path, old_text: "a", new_text: "b" }),
      await call(runtime, "file_read", { op: "list", path }),
      await call(runtime, "glob", { pattern: "*", path }),
      await call(runtime, "grep", { pattern: "x", path }),
    ];
    for (const outcome of refusals) {
      expect(codeOf(outcome)).toBe("outside_root");
      expect(textOf(outcome)).toContain(join(base, A));
    }
    expect(existsSync(join(base, "x.txt"))).toBe(false);
  });

  test("a link that points out is refused", async () => {
    const runtime = builtinTools(sessionWorkspaces({ option: base, fallback: "f" }), { tools: FILES });
    await call(runtime, "file_read", { op: "list" });
    const outside = join(base, "outside");
    mkdirSync(outside);
    writeFileSync(join(outside, "secret.txt"), "top secret");
    try {
      symlinkSync(outside, join(base, A, "link"), "junction");
    } catch {
      return; // no permission to make a link here
    }
    expect(codeOf(await call(runtime, "file_read", { op: "read", path: "link/secret.txt" }))).toBe("outside_root");
    expect(codeOf(await call(runtime, "grep", { pattern: "secret", path: "link" }))).toBe("outside_root");
    // a walk follows no link either
    expect(textOf(await call(runtime, "grep", { pattern: "secret" }))).toBe("(no match)");
  });

  test("the absolute path of the folder, which the model is told, is accepted", async () => {
    const runtime = builtinTools(sessionWorkspaces({ option: base, fallback: "f" }), { tools: FILES });
    await call(runtime, "file_write", { op: "write", path: "in.txt", content: "hello" });
    expect(textOf(await call(runtime, "file_read", { op: "read", path: join(base, A, "in.txt") }))).toBe("hello");
  });
});

describe("file_write op edit", () => {
  let runtime: LocalRuntime;
  const put = (name: string, content: string | Buffer): void => {
    mkdirSync(join(base, A), { recursive: true });
    writeFileSync(join(base, A, name), content);
  };
  const read = (name: string): string => readFileSync(join(base, A, name), "utf8");
  beforeEach(() => {
    runtime = builtinTools(sessionWorkspaces({ option: base, fallback: "f" }), { tools: FILES });
  });

  test.each([
    ["one match", "a b c", { old_text: "b", new_text: "X" }, "a X c", "1 replacement"],
    ["deletion", "a b c", { old_text: " b", new_text: "" }, "a c", "1 replacement"],
    ["every match with replace_all", "x y x", { old_text: "x", new_text: "z", replace_all: true }, "z y z", "2 replacements"],
    ["a CRLF file written back in CRLF", "a\r\nb\r\nc\r\n", { old_text: "a\nb", new_text: "A\nB" }, "A\r\nB\r\nc\r\n", "1 replacement"],
    ["no trailing newline stays so", "a\nb", { old_text: "b", new_text: "c" }, "a\nc", "1 replacement"],
    ["a trailing newline stays", "a\nb\n", { old_text: "b", new_text: "c" }, "a\nc\n", "1 replacement"],
  ])("%s", async (_name, before, input, after, said) => {
    put("f.txt", before);
    const outcome = await call(runtime, "file_write", { op: "edit", path: "f.txt", ...input });
    expect(textOf(outcome)).toContain(said);
    expect(textOf(outcome)).toContain("@@ line ");
    expect(read("f.txt")).toBe(after);
  });

  test.each([
    ["not found", "abc", { old_text: "zzz", new_text: "y" }, "no_match"],
    ["several without replace_all", "x x", { old_text: "x", new_text: "y" }, "ambiguous"],
    ["old equals new", "abc", { old_text: "a", new_text: "a" }, "no_change"],
    ["empty old text", "abc", { old_text: "", new_text: "a" }, "empty_old_text"],
  ])("refused: %s", async (_name, before, input, code) => {
    put("f.txt", before);
    const outcome = await call(runtime, "file_write", { op: "edit", path: "f.txt", ...input });
    expect(codeOf(outcome)).toBe(code);
    expect(read("f.txt")).toBe(before);
  });

  test.each([
    ["no_match", "abc", { old_text: "zzz", new_text: "y" }, "Read the file and copy the text"],
    ["ambiguous", "x x", { old_text: "x", new_text: "y" }, "replace_all=true"],
    ["too_large", "a".repeat(2_000_001), { old_text: "a", new_text: "b" }, "takes at most"],
  ])("a rejected edit says its code and a hint as text: %s", async (code, before, input, hint) => {
    put("f.txt", before);
    const text = textOf(await call(runtime, "file_write", { op: "edit", path: "f.txt", ...input }));
    expect(text.startsWith(`${code}: `)).toBe(true);
    expect(text).toContain(hint);
  });

  test("the count is stated when it is ambiguous", async () => {
    put("f.txt", "x x x");
    expect(textOf(await call(runtime, "file_write", { op: "edit", path: "f.txt", old_text: "x", new_text: "y" }))).toContain("3 times");
  });

  test("a missing file says to use op write", async () => {
    const outcome = await call(runtime, "file_write", { op: "edit", path: "none.txt", old_text: "a", new_text: "b" });
    expect(codeOf(outcome)).toBe("not_found");
    expect(textOf(outcome)).toContain("file_write op write");
  });

  test("a binary file and a file over the cap are refused", async () => {
    put("b.bin", Buffer.from([1, 2, 0, 3]));
    expect(codeOf(await call(runtime, "file_write", { op: "edit", path: "b.bin", old_text: "a", new_text: "b" }))).toBe("not_text");
    put("big.txt", "a".repeat(2_000_001));
    expect(codeOf(await call(runtime, "file_write", { op: "edit", path: "big.txt", old_text: "a", new_text: "b" }))).toBe("too_large");
  });

  test("it leaves no temporary file behind", async () => {
    put("f.txt", "a");
    await call(runtime, "file_write", { op: "edit", path: "f.txt", old_text: "a", new_text: "b" });
    expect(textOf(await call(runtime, "file_read", { op: "list", pattern: "*.tmp" }))).toBe("(nothing matches)");
  });

  test("file_write is a delete tool, asked about on every call, whichever op", async () => {
    const specs = await runtime.tools(aiToolListEverything());
    const write = specs.find((spec) => spec.tool.name === "file_write")!;
    expect([write.access, write.approval]).toEqual([AiToolAccess.Delete, AiToolApproval.Call]);
  });
});

describe("glob and grep", () => {
  let runtime: LocalRuntime;
  const put = (name: string, content: string | Buffer): void => {
    const file = join(base, A, name);
    mkdirSync(join(file, ".."), { recursive: true });
    writeFileSync(file, content);
  };
  beforeEach(() => {
    runtime = builtinTools(sessionWorkspaces({ option: base, fallback: "f" }), { tools: FILES });
    put("Joke.cs", "class Joke {}\nclass Other {}\n");
    put("src/a.ts", "const one = 1;\nconst two = 2;\n");
    put("src/deep/b.ts", "const THREE = 3;\n");
    put("node_modules/x/c.ts", "const one = 1;\n");
    put("bin/d.cs", "class Joke {}\n");
  });

  test.each([
    ["by extension at any depth", "**/*.ts", ".", "src/a.ts\nsrc/deep/b.ts"],
    ["a top-level file through **/", "**/*.cs", ".", "Joke.cs"],
    ["one folder only", "src/*.ts", ".", "src/a.ts"],
    ["from a subfolder, paths stay relative to the working folder", "*.ts", "src", "src/a.ts"],
    ["braces", "**/*.{cs,ts}", ".", "Joke.cs\nsrc/a.ts\nsrc/deep/b.ts"],
    ["nothing", "*.rs", ".", "(no match)"],
    ["an ignored folder is searched when it is the path", "*.ts", "node_modules/x", "node_modules/x/c.ts"],
  ])("glob %s", async (_name, pattern, path, expected) => {
    expect(textOf(await call(runtime, "glob", { pattern, path }))).toBe(expected);
  });

  test("glob truncates and says how many", async () => {
    for (let i = 0; i < 502; i += 1) {
      put(`many/f${String(i).padStart(3, "0")}.txt`, "x");
    }
    const lines = textOf(await call(runtime, "glob", { pattern: "many/*.txt" })).split("\n");
    expect(lines).toHaveLength(501);
    expect(lines[500]).toBe("(truncated: 500 of 502 matches shown)");
  });

  test.each(["glob", "grep"] as const)("%s of 650 files gives the event loop a turn between batches of files", async (tool) => {
    for (let i = 0; i < 650; i += 1) {
      put(`yield/f${i}.txt`, "x");
    }
    let turns = 0;
    const beat = setInterval(() => void (turns += 1), 0);
    const input = tool === "glob" ? { pattern: "yield/*.txt" } : { pattern: "x", path: "yield" };
    const outcome = await call(runtime, tool, input);
    clearInterval(beat);
    expect(outcome.kind).toBe("completed");
    // 650 files are 3 yields (every 200); the timer got turns while the walk ran
    expect(turns).toBeGreaterThanOrEqual(1);
  });

  test("file_read list of 650 entries gives the event loop a turn", async () => {
    for (let i = 0; i < 650; i += 1) {
      put(`listing/f${i}.txt`, "x");
    }
    let turns = 0;
    const beat = setInterval(() => void (turns += 1), 0);
    const outcome = await call(runtime, "file_read", { op: "list", path: "listing", limit: 1000 });
    clearInterval(beat);
    expect(outcome.kind).toBe("completed");
    expect(turns).toBeGreaterThanOrEqual(1);
  });

  test("glob and grep refuse a bad pattern with the history search's codes", async () => {
    expect(codeOf(await call(runtime, "glob", { pattern: "{a" }))).toBe("bad_pattern");
    expect(codeOf(await call(runtime, "glob", { pattern: "a".repeat(201) }))).toBe("pattern_too_long");
    expect(codeOf(await call(runtime, "grep", { pattern: "(" }))).toBe("bad_pattern");
    expect(codeOf(await call(runtime, "grep", { pattern: "a".repeat(201) }))).toBe("pattern_too_long");
    expect(codeOf(await call(runtime, "grep", { pattern: "(a+)+$" }))).toBe("bad_pattern");
  });

  test.each([
    ["a literal", { pattern: "const one" }, "src/a.ts:1:const one = 1;"],
    ["a regex", { pattern: "const (one|two)", glob: "*.ts" }, "src/a.ts:1:const one = 1;\nsrc/a.ts:2:const two = 2;"],
    ["case is kept", { pattern: "three" }, "(no match)"],
    ["ignore_case", { pattern: "three", ignore_case: true }, "src/deep/b.ts:1:const THREE = 3;"],
    ["context lines", { pattern: "two", context_lines: 1 }, "src/a.ts-1-const one = 1;\nsrc/a.ts:2:const two = 2;\nsrc/a.ts-3-"],
    ["a glob filter on the name", { pattern: "class Joke", glob: "*.cs" }, "Joke.cs:1:class Joke {}"],
    ["a single file", { pattern: "class", path: "Joke.cs" }, "Joke.cs:1:class Joke {}\nJoke.cs:2:class Other {}"],
    ["files only", { pattern: "const", output: "files" }, "src/a.ts\nsrc/deep/b.ts"],
    ["count", { pattern: "const", output: "count" }, "src/a.ts:2\nsrc/deep/b.ts:1\ntotal: 3 in 2 files"],
  ])("grep %s", async (_name, input, expected) => {
    expect(textOf(await call(runtime, "grep", input))).toBe(expected);
  });

  test("grep skips a binary file and a large one, saying so", async () => {
    put("bin.dat", Buffer.from("class\0binary"));
    put("large.txt", `class ${"a".repeat(1_000_001)}`);
    expect(textOf(await call(runtime, "grep", { pattern: "class Joke", glob: "*.cs" }))).toBe("Joke.cs:1:class Joke {}");
    expect(textOf(await call(runtime, "grep", { pattern: "class", glob: "*.{dat,txt}" }))).toBe("(no match)\n(2 binary or large files skipped)");
  });

  test("grep stops at max_results, and cuts a long line", async () => {
    put("m.txt", `${"hit\n".repeat(20)}${"x".repeat(400)} hit\n`);
    const lines = textOf(await call(runtime, "grep", { pattern: "hit", path: "m.txt", max_results: 5 })).split("\n");
    expect(lines).toHaveLength(6);
    expect(lines[5]).toBe("(stopped at 5 matches; narrow the pattern, path or glob)");
    const long = textOf(await call(runtime, "grep", { pattern: "x+ hit", path: "m.txt" }));
    expect(long).toContain("[line cut, 404 characters]");
    expect(long).toContain("(1 long line cut at 300 characters)");
  });

  test("grep stops at its time budget with the partial results", async () => {
    let tick = 0;
    const slow = builtinTools(sessionWorkspaces({ option: base, fallback: "f" }), { tools: FILES, searchBudgetMs: 10, searchNow: () => (tick += 6) });
    const text = textOf(await call(slow, "grep", { pattern: "const" }));
    expect(text).toContain("timed_out: stopped after 0 s");
    expect(text).toContain("partial");
  });

  test("grep does not read a secret file", async () => {
    put(".env", "TOKEN=class");
    expect(textOf(await call(runtime, "grep", { pattern: "TOKEN" }))).toBe("(no match)");
  });

  test("they are read tools: never asked about, as file_read is", async () => {
    const specs = await runtime.tools(aiToolListEverything());
    const shape = (name: string): unknown[] => {
      const spec = specs.find((item) => item.tool.name === name)!;
      return [spec.access, spec.approval];
    };
    expect(shape("grep")).toEqual(shape("file_read"));
    expect(shape("glob")).toEqual(shape("file_read"));
  });
});

describe("file_write op edit replaces the file even when Windows holds it for a moment", () => {
  const locked = (code: string): NodeJS.ErrnoException => Object.assign(new Error(code), { code });
  const run = (renames: readonly (string | null)[]) => {
    const calls = { rename: 0, write: [] as string[], sleep: [] as number[] };
    const ops = {
      rename: () => {
        const code = renames[Math.min(calls.rename, renames.length - 1)];
        calls.rename += 1;
        if (code !== null && code !== undefined) {
          throw locked(code);
        }
      },
      write: (_path: string, text: string) => void calls.write.push(text),
      sleep: (ms: number) => void calls.sleep.push(ms),
    };
    return { calls, ops };
  };

  test.each([
    ["renames at once", [null], 1, [], false],
    ["EPERM twice, then renames", ["EPERM", "EPERM", null], 3, [15, 30], false],
    ["EBUSY once, then renames", ["EBUSY", null], 2, [15], false],
    ["EACCES that never clears: written in place", ["EACCES"], 6, [15, 30, 60, 120, 240], true],
    ["EPERM that never clears: written in place", ["EPERM"], 6, [15, 30, 60, 120, 240], true],
  ] as const)("%s", async (_name, renames, tries, waits, written) => {
    const { calls, ops } = run(renames);
    await replaceFile("a.tmp", "a", "new text", ops);
    expect(calls.rename).toBe(tries);
    expect(calls.sleep).toEqual(waits as unknown as number[]);
    expect(calls.write).toEqual(written ? ["new text"] : []);
  });

  test("any other error is raised, with no wait and no write", async () => {
    const { calls, ops } = run(["ENOENT"]);
    await expect(replaceFile("a.tmp", "a", "new text", ops)).rejects.toThrow("ENOENT");
    expect(calls).toEqual({ rename: 1, write: [], sleep: [] });
  });
});

describe("a session bound to a project works in the project's folder", () => {
  const root = join(tmpdir(), "ah-project");
  const pick = (binding: { projectRoot: string; workspace: string | null } | null) =>
    sessionWorkspaces({ option: join(tmpdir(), "ah-base"), fallback: "f", folder: () => (binding === null ? undefined : projectFolder(binding)) });

  test.each([
    ["no binding: the session id under the base", null, A, join(tmpdir(), "ah-base", A)],
    ["a project: its root", { projectRoot: root, workspace: null }, A, resolve(root)],
    ["a task folder: workspaces/<name>", { projectRoot: root, workspace: "fix-1" }, A, join(root, "workspaces", "fix-1")],
    ["a call outside a session, no binding: shared", null, null, join(tmpdir(), "ah-base", "shared")],
  ])("%s", (_name, binding, session, expected) => {
    expect(pick(binding)(toolCallContext(session === null ? null : hex(session)))).toBe(expected);
  });

  test.each(["../x", "a/b", "a\\b", "..", ".", "", "/abs", ".hidden", "a".repeat(101)])("the workspace name %p is refused", (name) => {
    expect(() => projectFolder({ projectRoot: root, workspace: name })).toThrow();
  });

  test("the guard confines the tools to the chosen folder: .. is refused, files go to the project", async () => {
    const project = join(base, "proj");
    mkdirSync(project);
    const runtime = builtinTools(pick({ projectRoot: project, workspace: null }), { tools: FILES });
    expect(textOf(await call(runtime, "file_write", { op: "write", path: "a.txt", content: "x" }))).toContain("wrote");
    expect(readFileSync(join(project, "a.txt"), "utf8")).toBe("x");
    expect(codeOf(await call(runtime, "file_read", { op: "read", path: "../x.txt" }))).toBe("outside_root");
  });
});
