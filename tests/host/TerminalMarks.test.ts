import { afterEach, describe, expect, test } from "bun:test";

import { TERMINAL_RUN_OUTPUT_CHARS, TerminalCwdSource, TerminalRunReason, TerminalShellKind } from "@agent-harness/core";
import { FakePtyDriver } from "@agent-harness/host/terminals/FakePtyDriver";
import { CommandPhase, CommandTracker, MarkKind, MarkScanner, parseExitCode } from "@agent-harness/host/terminals/Marks";
import { TerminalRegistry } from "@agent-harness/host/terminals/Registry";
import { shellIntegration } from "@agent-harness/host/terminals/Shells";
import type { DetectedShell } from "@agent-harness/host/terminals/Shells";

// OSC 633 marks: the scanner over a byte stream (chunks, terminators, noise), the tracker's transitions, and the registry's slice of the last command.

const BEL = "\x07";
const ST = "\x1b\\";
const osc = (body: string, end = BEL): string => `\x1b]633;${body}${end}`;
const scan = (...chunks: string[]) => {
  const scanner = new MarkScanner();
  return chunks.flatMap((chunk) => scanner.feed(Buffer.from(chunk)));
};
const kinds = (...chunks: string[]): string[] => scan(...chunks).map((mark) => `${mark.kind}${mark.param === "" ? "" : `=${mark.param}`}`);

describe("the scanner", () => {
  test.each([
    ["BEL terminator", [osc("A")], ["A"]],
    ["ST terminator", [osc("A", ST)], ["A"]],
    ["exit code", [osc("D;127")], ["D=127"]],
    ["command line", [osc("E;ls -la")], ["E=ls -la"]],
    ["all kinds in order", [osc("A") + osc("B") + osc("C") + osc("D;0")], ["A", "B", "C", "D=0"]],
    ["split inside the introducer", ["\x1b", "]633;A\x07"], ["A"]],
    ["split inside the payload", ["\x1b]633;D;", "4", "2\x07"], ["D=42"]],
    ["split before the ST", ["\x1b]633;A\x1b", "\\"], ["A"]],
    ["unknown OSC (a title)", ["\x1b]0;my title\x07" + osc("A")], ["A"]],
    ["another 633 letter", [osc("Z")], []],
    ["no OSC at all", ["hello \x1b[31mred\x1b[0m\r\n"], []],
    ["a DCS is not looked at", ["\x1bP633;A\x1b\\"], []],
    ["a cut sequence then a new one", ["\x1b]633;D;\x1b]633;A\x07"], ["A"]],
  ])("%s", (_name, chunks, expected) => {
    expect(kinds(...chunks)).toEqual(expected);
  });

  test("offsets are the ring's: start at the ESC, end after the terminator", () => {
    const [mark] = scan("abc", osc("D;1"));
    expect(mark).toMatchObject({ kind: MarkKind.CommandFinished, start: 3, end: 3 + osc("D;1").length });
  });

  test("a payload over the limit is dropped without a mark", () => {
    expect(kinds(osc(`E;${"x".repeat(5000)}`) + osc("A"))).toEqual(["A"]);
  });
});

describe("the tracker", () => {
  const run = (...marks: string[]) => {
    const tracker = new CommandTracker();
    for (const mark of scan(marks.join(""))) {
      tracker.apply(mark);
    }
    return tracker;
  };

  test.each([
    ["nothing", [], CommandPhase.Idle],
    ["a prompt", [osc("A")], CommandPhase.Prompt],
    ["a typed command", [osc("A"), osc("B")], CommandPhase.Input],
    ["a running command", [osc("A"), osc("B"), osc("C")], CommandPhase.Running],
    ["a finished command", [osc("A"), osc("B"), osc("C"), osc("D;3")], CommandPhase.Finished],
    ["a B with no prompt is ignored", [osc("B")], CommandPhase.Idle],
    ["the next prompt", [osc("C"), osc("D;0"), osc("A")], CommandPhase.Prompt],
  ])("%s -> %s", (_name, marks, phase) => {
    expect(run(...marks).phase).toBe(phase);
  });

  test("a finished command has its start, end, exit code and line", () => {
    const text = osc("A") + osc("E;ls") + osc("C");
    const tracker = run(text, "out", osc("D;3"));
    expect(tracker.last).toEqual({ startOffset: text.length, endOffset: text.length + 3, exitCode: 3, commandLine: "ls" });
  });

  test("a D with no C finishes with an unknown start", () => {
    expect(run(osc("D;0")).last).toMatchObject({ startOffset: null, exitCode: 0 });
  });

  test.each([["0", 0], ["-1", -1], ["", null], ["x", null]])("exit code %p is %p", (param, code) => {
    expect(parseExitCode(param)).toBe(code);
  });
});

describe("shell integration", () => {
  const shell = (kind: TerminalShellKind): DetectedShell => ({ id: kind, kind, label: kind, executable: kind, args: [], interruptKillsChildren: false });

  test.each([
    [TerminalShellKind.Pwsh, true],
    [TerminalShellKind.Powershell, true],
    [TerminalShellKind.Bash, true],
    [TerminalShellKind.GitBash, true],
    [TerminalShellKind.Zsh, false],
    [TerminalShellKind.Fish, false],
    [TerminalShellKind.Sh, false],
    [TerminalShellKind.Cmd, false],
    [TerminalShellKind.Wsl, false],
  ])("%s is integrated: %p", (kind, integrated) => {
    expect(shellIntegration(shell(kind)) !== null).toBe(integrated);
  });

  test("bash is set up through its environment, PowerShell through an encoded command", () => {
    expect(shellIntegration(shell(TerminalShellKind.Bash))?.env["PROMPT_COMMAND"]).toContain("633;D");
    expect(shellIntegration(shell(TerminalShellKind.Pwsh))?.args).toContain("-EncodedCommand");
  });
});

describe("the registry: the last command", () => {
  const open: TerminalRegistry[] = [];
  afterEach(async () => {
    await Promise.all(open.splice(0).map((registry) => registry.disposeAll()));
  });
  const make = (kind: TerminalShellKind = TerminalShellKind.Bash, agent = true) => {
    const driver = new FakePtyDriver();
    const registry = new TerminalRegistry({ driver, coalesceMs: 1, env: () => ({ PATH: "/bin" }) });
    open.push(registry);
    const view = registry.create({
      ownerId: "ann",
      shell: { id: kind, kind, label: kind, executable: kind, args: ["-i"], interruptKillsChildren: false },
      cwd: "/w",
      cwdSource: TerminalCwdSource.Default,
      cols: 80,
      rows: 24,
      ...(agent ? { agentEnv: true } : {}),
    });
    return { driver, registry, id: view.id, pty: driver.spawned[0]! };
  };

  test("the output between C and D, the exit code, and the line", () => {
    const { registry, id, pty } = make();
    pty.emit(`${osc("A")}$ ${osc("B")}${osc("E;make")}${osc("C")}\x1b[32mbuilt\x1b[0m\r\nwarn\r\n${osc("D;2")}${osc("A")}$ `);
    expect(registry.readLastCommand(id)).toEqual({ exitCode: 2, output: "built\nwarn", truncated: false, commandLine: "make" });
  });

  test("a shell with no marks has no last command", () => {
    const { registry, id, pty } = make();
    pty.emit("$ ls\r\nfile\r\n");
    expect(registry.readLastCommand(id)).toBeNull();
    expect(registry.hasMarks(id)).toBe(false);
  });

  test("only the agent's terminals are started with marks", () => {
    expect(make(TerminalShellKind.Bash, true).pty.spec.env).toHaveProperty("PROMPT_COMMAND");
    expect(make(TerminalShellKind.Bash, false).pty.spec.env).not.toHaveProperty("PROMPT_COMMAND");
  });
});

describe("the registry: runCommand", () => {
  const open: TerminalRegistry[] = [];
  afterEach(async () => {
    await Promise.all(open.splice(0).map((registry) => registry.disposeAll()));
  });
  const make = (kind: TerminalShellKind = TerminalShellKind.Bash) => {
    const driver = new FakePtyDriver();
    const registry = new TerminalRegistry({ driver, coalesceMs: 1, env: () => ({ PATH: "/bin" }) });
    open.push(registry);
    const id = registry.create({ ownerId: "ann", shell: { id: kind, kind, label: kind, executable: kind, args: [], interruptKillsChildren: false }, cwd: "/w", cwdSource: TerminalCwdSource.Default, cols: 80, rows: 24, agentEnv: true }).id;
    return { registry, id, pty: driver.spawned[0]! };
  };
  const later = (ms: number, work: () => void): void => void setTimeout(work, ms);

  test("a command with marks: its exit code and output, reason finished", async () => {
    const { registry, id, pty } = make();
    pty.emit(`${osc("D;0")}${osc("A")}$ `);
    later(20, () => pty.emit(`ls\r\n${osc("C")}a.txt\r\n${osc("D;1")}${osc("A")}$ `));
    const ran = await registry.runCommand(id, { command: "ls", timeoutMs: 2000 });
    expect(pty.typed).toBe("ls\r");
    expect(ran).toMatchObject({ reason: TerminalRunReason.Finished, exitCode: 1, output: "a.txt", marks: true, truncated: false });
  });

  test("a shell with no start mark: the echo of the typed line is dropped", async () => {
    const { registry, id, pty } = make(TerminalShellKind.Pwsh);
    pty.emit(`${osc("D;0")}${osc("A")}PS> `);
    later(20, () => pty.emit(`ls\r\nfile\r\n${osc("D;0")}${osc("A")}PS> `));
    expect(await registry.runCommand(id, { command: "ls", timeoutMs: 2000 })).toMatchObject({ reason: TerminalRunReason.Finished, exitCode: 0, output: "file" });
  });

  test("a command that does not finish times out with its output so far", async () => {
    const { registry, id, pty } = make();
    pty.emit(osc("A"));
    later(10, () => pty.emit(`${osc("C")}partial\r\n`));
    const ran = await registry.runCommand(id, { command: "sleep 9", timeoutMs: 100 });
    expect(ran).toMatchObject({ reason: TerminalRunReason.Timeout, exitCode: null, marks: true });
    expect(ran.output).toContain("partial");
  });

  test("a shell with no marks falls back to quiet output and says so", async () => {
    const { registry, id, pty } = make(TerminalShellKind.Zsh);
    later(10, () => pty.emit("ls\r\nfile\r\n"));
    const ran = await registry.runCommand(id, { command: "ls", timeoutMs: 3000 });
    expect(ran).toMatchObject({ reason: TerminalRunReason.Idle, exitCode: null, marks: false, output: "file" });
  });

  test("a long output keeps its end and is truncated", async () => {
    const { registry, id, pty } = make();
    pty.emit(osc("A"));
    later(20, () => pty.emit(`${osc("C")}${"x".repeat(TERMINAL_RUN_OUTPUT_CHARS + 50)}\r\n${osc("D;0")}`));
    const ran = await registry.runCommand(id, { command: "big", timeoutMs: 2000 });
    expect(ran.truncated).toBe(true);
    expect(ran.output).toHaveLength(TERMINAL_RUN_OUTPUT_CHARS);
  });

  test("a shell that ends during the run ends it with exit", async () => {
    const { registry, id, pty } = make();
    pty.emit(osc("A"));
    later(20, () => pty.end(0));
    expect(await registry.runCommand(id, { command: "exit", timeoutMs: 2000 })).toMatchObject({ reason: TerminalRunReason.Exit });
  });
});
