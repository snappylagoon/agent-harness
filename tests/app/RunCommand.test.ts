import { describe, expect, test } from "bun:test";

import { AgentError } from "@agent-harness/client-sdk";

import { isClientActionId, performClientAction } from "@agent-harness/app/features/chat/ClientActions";
import type { ActionEnv } from "@agent-harness/app/features/chat/ClientActions";
import { FailureKind, LineKind, OutcomeKind, decideLine, deletedSession, failureOf, outcomeOf, parseCommandLine, staleOf, usageText } from "@agent-harness/app/features/chat/RunCommand";
import type { Failure, Outcome, RunResult } from "@agent-harness/app/features/chat/RunCommand";

// The command runner's decisions, pure: is a message a command line, what each answer and each refusal of `commands.run` asks of the app, what an
// action made stale, and the client actions the app performs.

describe("the command line", () => {
  test.each([
    ["/rename Quarterly review", { name: "rename", arguments: "Quarterly review" }],
    ["/stop", { name: "stop", arguments: "" }],
    ["  /git:status  ", { name: "git:status", arguments: "" }],
    ["/label env=prod", { name: "label", arguments: "env=prod" }],
    ["/steer a\nb", { name: "steer", arguments: "a\nb" }],
    ["/etc/hosts", null],
    ["/", null],
    ["/Rename x", null],
    ["hello /stop", null],
    ["", null],
  ])("%j is %j", (text, expected) => {
    expect(parseCommandLine(text)).toEqual(expected);
  });

  test.each([
    ["preview before a session exists", "/test-chat-messages", { hasSession: false, hasFiles: false }, LineKind.Preview],
    ["preview in a chat", "/test-chat-messages", { hasSession: true, hasFiles: false }, LineKind.Preview],
    ["preview keeps attachments local", "/test-chat-messages", { hasSession: false, hasFiles: true }, LineKind.Preview],
    ["a command with a session", "/stop", { hasSession: true, hasFiles: false }, LineKind.Run],
    ["plain text", "hello", { hasSession: true, hasFiles: false }, LineKind.Send],
    ["a path", "/etc/hosts", { hasSession: true, hasFiles: false }, LineKind.Send],
    ["files attached: the message goes as a message", "/stop", { hasSession: true, hasFiles: true }, LineKind.Send],
    ["the landing has no session to run in", "/stop", { hasSession: false, hasFiles: false }, LineKind.Send],
  ])("%s: %s", (_what, text, context, kind) => {
    expect(decideLine(text, context).kind).toBe(kind);
  });
});

const prompt = { kind: "prompt", command: "review", text: "Review it", request: {}, turn: null, queued: true, waitingOn: null, created: true } as unknown as RunResult;

describe("an answer", () => {
  test.each<[string, RunResult, Outcome]>([
    ["a prompt queued behind the running turn", prompt, { kind: OutcomeKind.Started, turn: null, text: "Review it", queued: true }],
    ["an action", { kind: "action", command: "rename", ok: true, message: "Renamed", effects: ["session.title"] }, { kind: OutcomeKind.Notice, ok: true, message: "Renamed", effects: ["session.title"] }],
    ["a failed action", { kind: "action", command: "rename", ok: false, message: "No title", effects: [] }, { kind: OutcomeKind.Notice, ok: false, message: "No title", effects: [] }],
    ["a client command", { kind: "client", command: "theme", clientAction: "set_theme", arguments: { mode: "dark" } }, { kind: OutcomeKind.Client, action: "set_theme", arguments: { mode: "dark" } }],
  ])("%s", (_what, result, outcome) => {
    expect(outcomeOf(result)).toEqual(outcome);
  });

  test.each<[string[], string[]]>([
    [["session.title"], ["sessions"]],
    [["turn.canceled"], ["sessions", "usage"]],
    [["approval.answered", "memory.added"], ["approvals", "sessions", "memory"]],
    [["file.attached"], ["files"]],
    [["something.new"], ["sessions"]],
    [[], []],
  ])("effects %j make %j stale", (effects, stale) => {
    expect([...staleOf(effects)] as string[]).toEqual(stale);
  });

  test("deleting the session is told apart", () => {
    expect([deletedSession(["session.deleted"]), deletedSession(["session.title"])]).toEqual([true, false]);
  });
});

describe("a refusal", () => {
  const line = { name: "ren", arguments: "x" };
  const failed = (code: string, details: Record<string, unknown> | null = null) => new AgentError({ code, message: `engine: ${code}`, details });
  test.each<[string, unknown, Failure]>([
    ["asks first", failed("command_needs_confirmation"), { kind: FailureKind.Confirm }],
    ["unknown, with suggestions", failed("command_not_found", { suggestions: ["rename", "remember"] }), { kind: FailureKind.SendAsTyped, notice: "Unknown command /ren. Did you mean /rename, /remember?" }],
    ["unknown, with none (the text goes as typed, silently)", failed("command_not_found", { suggestions: [] }), { kind: FailureKind.SendAsTyped, notice: null }],
    ["unknown, with no details", failed("command_not_found"), { kind: FailureKind.SendAsTyped, notice: null }],
    ["not expandable", failed("command_not_expandable"), { kind: FailureKind.SendAsTyped, notice: null }],
    ["wrong arguments", failed("command_invalid_arguments", { hint: "[title]" }), { kind: FailureKind.Usage, hint: "[title]", message: "engine: command_invalid_arguments" }],
    ["off", failed("command_disabled", { reason: "workspace_off" }), { kind: FailureKind.Refused, message: expect.stringContaining("/ren is off: Commands of the working folder are off") }],
    ["off for a reason the app does not know", failed("command_disabled", { reason: "new_reason" }), { kind: FailureKind.Refused, message: "/ren is off: engine: command_disabled" }],
    ["not allowed", failed("command_forbidden"), { kind: FailureKind.Refused, message: "You are not allowed to run /ren here." }],
    ["a full queue", failed("queue_full"), { kind: FailureKind.Failed, error: expect.any(AgentError) }],
    ["something thrown that is not an engine error", new Error("boom"), { kind: FailureKind.Failed, error: expect.any(Error) }],
  ])("%s", (_what, error, failure) => {
    expect(failureOf(error, line)).toEqual(failure);
  });

  test("the usage text names the command, its form and the problem", () => {
    expect(usageText({ name: "label", arguments: "" }, { kind: FailureKind.Usage, hint: "<key>=<value>", message: "pair is required" })).toBe("Usage: /label <key>=<value>. pair is required");
  });
});

describe("client actions", () => {
  test.each([
    ["new_session", true],
    ["open_delegates", true],
    ["fly_to_the_moon", false],
  ])("%s is an id of the app: %p", (id, known) => {
    expect(isClientActionId(id)).toBe(known);
  });

  const envOf = (calls: string[]): ActionEnv => ({
    sessionId: "s1",
    lastTurnId: "t9",
    go: (path) => calls.push(`go ${path}`),
    focusComposer: () => calls.push("focus"),
    openQueue: () => calls.push("queue"),
    attachFiles: () => calls.push("attach"),
    openPlus: (sub) => calls.push(`plus ${sub}`),
    openModal: (kind) => calls.push(`modal ${kind}`),
    showHelp: (search) => calls.push(`help ${search}`),
    setTheme: (choice) => calls.push(`theme ${choice}`),
    nextTheme: () => calls.push("next theme"),
    toggleSidebar: () => calls.push("sidebar"),
    version: "1.0",
    workspace: async () => "C:/work",
    showFolder: async () => false,
    copy: (text) => calls.push(`copy ${text}`),
  });

  test.each<[string, string, Record<string, unknown>, string[]]>([
    ["open_queue", "open_queue", {}, ["queue"]],
    ["new_session", "new_session", {}, ["go /sessions?new=1", "focus"]],
    ["open_session with an id", "open_session", { session: "s7" }, ["go /sessions/s7"]],
    ["open_session without", "open_session", {}, ["go /sessions/all"]],
    ["open_tools opens the Tools modal", "open_tools", {}, ["modal tools"]],
    ["open_plugins opens the Plugins modal", "open_plugins", {}, ["modal plugins"]],
    ["open_skills opens the submenu", "open_skills", {}, ["plus skills"]],
    ["open_trace", "open_trace", {}, ["go /traces/s1/t9"]],
    ["explain_setting", "explain_setting", { key: "agent.model" }, ["go /settings?tab=explain&key=agent.model"]],
    ["open_doctor", "open_doctor", {}, ["go /settings?tab=doctor"]],
    ["set_theme with a mode", "set_theme", { mode: "dark" }, ["theme dark"]],
    ["set_theme with none toggles", "set_theme", {}, ["next theme"]],
    ["show_help with a name", "show_help", { name: "rename" }, ["help rename"]],
    ["toggle_sidebar", "toggle_sidebar", {}, ["sidebar"]],
    ["open_workspace falls back to the path", "open_workspace", {}, ["copy C:/work"]],
  ])("%s", async (_what, id, args, expected) => {
    const calls: string[] = [];
    await performClientAction(id, args, envOf(calls));
    expect(calls).toEqual(expected);
  });
});
