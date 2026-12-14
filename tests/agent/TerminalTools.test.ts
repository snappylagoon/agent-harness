import { describe, expect, test } from "bun:test";

import { AiErrorCode } from "@agent-harness/core/ErrorCodes";
import { PANE_PLACEMENTS, TERMINAL_READ_LINES, TerminalOpener, TerminalRunReason, TerminalStatus, TerminalWaitReason, TerminalWaitUntil } from "@agent-harness/core/Terminals";
import type { AgentTerminalPort, AgentTerminalView } from "@agent-harness/core/Terminals";
import { BuiltinTool, TERMINAL_TOOLS } from "@agent-harness/agent/tools/BuiltinNames";
import { builtinTools } from "@agent-harness/agent/tools/Builtin";
import { AiToolInvocationSchema, aiToolListOf } from "@agent-harness/agent/tools/Contract";
import type { AiToolSpec } from "@agent-harness/agent/tools/Contract";
import { denied } from "@agent-harness/agent/tools/Commands";
import { HIGH_RISK_TOOLS, commandLinesOf, shellCommandsOf } from "@agent-harness/agent/tools/Permissions";
import { terminalRunUnasked, terminalSendUnasked } from "@agent-harness/agent/tools/Terminals";

// The terminal tools over a fake port: who may use which terminal, the command rules on typed text, the line cursor, the screen and the wait.

const ME = "s1";
const view = (id: string, extra: Partial<AgentTerminalView> = {}): AgentTerminalView => ({
  id,
  title: id,
  cwd: "/w",
  shell: "bash",
  status: TerminalStatus.Running,
  exitCode: null,
  opener: TerminalOpener.Agent,
  shared: false,
  cols: 120,
  rows: 30,
  ...extra,
});

type Owned = { readonly view: AgentTerminalView; readonly owner: string | null };

function fakePort(owned: readonly Owned[], sent: string[] = []): AgentTerminalPort {
  const find = (id: string, write: boolean): AgentTerminalView => {
    const one = owned.find((entry) => entry.view.id === id);
    const visible = one !== undefined && (one.owner === ME || one.view.shared);
    if (one !== undefined && !visible && write && one.view.opener === TerminalOpener.User) {
      throw Object.assign(new Error("not shared"), { code: AiErrorCode.TerminalNotShared });
    }
    if (one === undefined || !visible) {
      throw Object.assign(new Error(`no terminal ${id}`), { code: AiErrorCode.TerminalNotFound });
    }
    return one.view;
  };
  const lines = Array.from({ length: 10 }, (_, index) => `line ${index}`);
  return {
    open: async () => view("new"),
    list: () => owned.filter((entry) => entry.owner === ME || entry.view.shared).map((entry) => entry.view),
    readLines: (id, input = {}) => {
      const target = find(id, false);
      const from = input.afterLine ?? 0;
      const taken = lines.slice(from, from + (input.maxLines ?? TERMINAL_READ_LINES));
      return { lines: taken, nextLine: from + taken.length, truncated: from === 0 && id === "cut", status: target.status, exitCode: target.exitCode };
    },
    readScreen: async (id) => ({ rows: ["$ vim", "~"], cursor: { row: 0, col: 5 }, alternate: true, status: find(id, false).status, exitCode: null }),
    send: (id, input) => {
      find(id, true);
      sent.push(`${input.text ?? ""}${input.enter === true ? "<enter>" : ""}${input.interrupt === true ? "<ctrl-c>" : ""}`);
      return { bytes: (input.text ?? "").length };
    },
    wait: async (id, input) => ({ reason: input.until === TerminalWaitUntil.Text ? TerminalWaitReason.Text : TerminalWaitReason.Timeout, status: find(id, false).status, exitCode: null, waitedMs: 12 }),
    run: async (id, input) => {
      find(id, true);
      sent.push(`run:${input.command}`);
      return id === "plain"
        ? { reason: TerminalRunReason.Idle, exitCode: null, output: "out", truncated: false, marks: false, status: TerminalStatus.Running, waitedMs: 3 }
        : { reason: TerminalRunReason.Finished, exitCode: 2, output: "boom", truncated: false, marks: true, status: TerminalStatus.Running, waitedMs: 5 };
    },
    close: async () => ({ closed: true }),
  };
}

async function call(port: AgentTerminalPort | null, tool: string, input: Record<string, unknown>): Promise<string> {
  const runtime = builtinTools("/tmp/unused", { tools: TERMINAL_TOOLS, ...(port === null ? {} : { terminals: () => port }) });
  const outcome = await runtime.invoke(AiToolInvocationSchema.parse({ callId: "c", tool, input, enabled: aiToolListOf([tool]), conversationId: ME }));
  return outcome.kind === "completed" ? outcome.output : outcome.kind === "failed" ? `${outcome.error.code}: ${outcome.error.message}` : outcome.kind;
}

const world: readonly Owned[] = [
  { view: view("mine"), owner: ME },
  { view: view("theirs"), owner: "s2" },
  { view: view("private", { opener: TerminalOpener.User }), owner: null },
  { view: view("shared", { opener: TerminalOpener.User, shared: true }), owner: null },
];

describe("ownership", () => {
  test.each([
    ["mine", true, null],
    ["theirs", false, AiErrorCode.TerminalNotFound],
    ["private", false, AiErrorCode.TerminalNotShared],
    ["shared", true, null],
  ])("send to %s", async (id, ok, code) => {
    const out = await call(fakePort(world), BuiltinTool.TerminalSend, { id, text: "ls", enter: true });
    if (ok) {
      expect(JSON.parse(out)).toEqual({ bytes: 2 });
    } else {
      expect(out.startsWith(`${code}:`)).toBe(true);
    }
  });

  test("list shows the own agent terminal and the shared one only", async () => {
    const listed = JSON.parse(await call(fakePort(world), BuiltinTool.TerminalList, {})) as { id: string }[];
    expect(listed.map((one) => one.id)).toEqual(["mine", "shared"]);
  });

  test("the tools are not served without a port", async () => {
    const names = async (runtime: ReturnType<typeof builtinTools>) => (await runtime.tools(aiToolListOf(TERMINAL_TOOLS))).map((spec) => spec.tool.name);
    expect(await names(builtinTools("/tmp/unused", { tools: TERMINAL_TOOLS }))).toEqual([]);
    expect(await names(builtinTools("/tmp/unused", { tools: TERMINAL_TOOLS, terminals: () => null }))).toHaveLength(6);
  });
});

describe("terminal_open placement", () => {
  const opened = async (input: Record<string, unknown>) => JSON.parse(await call(fakePort(world), BuiltinTool.TerminalOpen, input)) as Record<string, unknown>;

  test.each(PANE_PLACEMENTS)("%s is accepted and echoed for the card", async (placement) => {
    expect((await opened({ placement }))["placement"]).toBe(placement);
  });

  test("left out: the answer is today's, with no placement", async () => {
    expect(await opened({})).toEqual({ id: "new", title: "new", cwd: "/w", status: TerminalStatus.Running, shell: "bash" });
  });

  test.each(["left", "", "new-group", 3])("%p is refused", async (placement) => {
    expect((await call(fakePort(world), BuiltinTool.TerminalOpen, { placement })).startsWith("{")).toBe(false);
  });
});

describe("command rules on typed text", () => {
  const spec = { tool: { name: BuiltinTool.TerminalSend } } as unknown as AiToolSpec;
  const refused = (text: string): string | null => shellCommandsOf(spec, { id: "t", text, enter: true }).map((line) => denied(line, ["rm *"])).find((rule) => rule !== null) ?? null;

  test("terminal_send is a shell tool and `text` carries its command lines", () => {
    expect(HIGH_RISK_TOOLS.shell).toContain(BuiltinTool.TerminalSend);
    expect(commandLinesOf({ id: "t", text: "ls\npwd" })).toEqual(["ls\npwd"]);
  });

  test.each([
    ["a denied line", "rm -rf x\n", "rm *"],
    ["a denied second line", "echo hi\nrm -rf x\n", "rm *"],
    ["a safe line", "ls\n", null],
  ])("%s", (_name, text, rule) => {
    expect(refused(text)).toBe(rule);
  });

  test("an interrupt alone has no command lines and is not asked", () => {
    expect(shellCommandsOf(spec, { id: "t", interrupt: true })).toEqual([]);
    expect(terminalSendUnasked({ id: "t", interrupt: true })).toBe(true);
  });

  test.each([
    ["ls", true],
    ["git status", true],
    ["git push origin main", false],
    ["rm -rf x", false],
  ])("%s is unasked: %p", (text, unasked) => {
    expect(terminalSendUnasked({ id: "t", text, enter: true })).toBe(unasked);
  });
});

describe("reading and waiting", () => {
  test("a second read from next_line repeats nothing, and max_lines caps", async () => {
    const port = fakePort(world);
    const first = JSON.parse(await call(port, BuiltinTool.TerminalRead, { id: "mine", max_lines: 4 })) as { lines: string[]; next_line: number };
    expect(first).toMatchObject({ lines: ["line 0", "line 1", "line 2", "line 3"], next_line: 4 });
    const second = JSON.parse(await call(port, BuiltinTool.TerminalRead, { id: "mine", after_line: first.next_line })) as { lines: string[]; next_line: number };
    expect(second.lines[0]).toBe("line 4");
    expect(second.next_line).toBe(10);
  });

  test("truncated is passed through", async () => {
    expect(JSON.parse(await call(fakePort([{ view: view("cut"), owner: ME }]), BuiltinTool.TerminalRead, { id: "cut" }))).toMatchObject({ truncated: true, status: TerminalStatus.Running, exit_code: null });
  });

  test("screen mode answers rows, cursor and alternate_screen", async () => {
    expect(JSON.parse(await call(fakePort(world), BuiltinTool.TerminalRead, { id: "mine", mode: "screen" }))).toMatchObject({ rows: ["$ vim", "~"], cursor: { row: 0, col: 5 }, alternate_screen: true });
  });

  test.each([
    [{ until: "text", text: "ok" }, { reason: TerminalWaitReason.Text }],
    [{ until: "idle" }, { reason: TerminalWaitReason.Timeout, waited_ms: 12 }],
  ])("wait %j", async (input, expected) => {
    expect(JSON.parse(await call(fakePort(world), BuiltinTool.TerminalWait, { id: "mine", ...input }))).toMatchObject({ status: TerminalStatus.Running, exit_code: null, ...expected });
  });

  test("a wait for text without a text is refused", async () => {
    expect(await call(fakePort(world), BuiltinTool.TerminalWait, { id: "mine", until: "text" })).toContain("text_required");
  });

  test("open answers id, title, cwd, status and shell", async () => {
    expect(JSON.parse(await call(fakePort(world), BuiltinTool.TerminalOpen, {}))).toEqual({ id: "new", title: "new", cwd: "/w", status: TerminalStatus.Running, shell: "bash" });
  });
});

describe("terminal_run", () => {
  const run = async (id: string, input: Record<string, unknown>, sent: string[] = []) => call(fakePort([...world, { view: view("plain"), owner: ME }], sent), BuiltinTool.TerminalRun, { id, ...input });

  test.each([
    ["mine", { reason: TerminalRunReason.Finished, exit_code: 2, output: "boom", marks: true }],
    ["plain", { reason: TerminalRunReason.Idle, exit_code: null, output: "out", marks: false }],
  ])("%s answers the run", async (id, expected) => {
    expect(JSON.parse(await run(id, { command: "make" }))).toMatchObject({ truncated: false, ...expected });
  });

  test.each([
    ["theirs", AiErrorCode.TerminalNotFound],
    ["private", AiErrorCode.TerminalNotShared],
  ])("a run in %s is refused", async (id, code) => {
    expect((await run(id, { command: "ls" })).startsWith(`${code}:`)).toBe(true);
  });

  test.each([
    ["two lines", { command: "ls\npwd" }],
    ["an empty command", { command: "" }],
    ["a timeout over the cap", { command: "ls", timeout_seconds: 9999 }],
  ])("%s is refused before the port", async (_name, input) => {
    const sent: string[] = [];
    expect((await run("mine", input, sent)).startsWith("{")).toBe(false);
    expect(sent).toEqual([]);
  });

  test("it is a shell tool: the command rules see its command", () => {
    const spec = { tool: { name: BuiltinTool.TerminalRun } } as unknown as AiToolSpec;
    expect(HIGH_RISK_TOOLS.shell).toContain(BuiltinTool.TerminalRun);
    expect(shellCommandsOf(spec, { id: "t", command: "rm -rf x" }).map((line) => denied(line, ["rm *"])).find((rule) => rule !== null)).toBe("rm *");
  });

  test.each([
    ["ls", true],
    ["git push origin main", false],
    ["", false],
  ])("%p is unasked: %p", (command, unasked) => {
    expect(terminalRunUnasked({ id: "t", command })).toBe(unasked);
  });
});
