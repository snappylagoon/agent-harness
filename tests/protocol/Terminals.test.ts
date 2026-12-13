import { describe, expect, test } from "bun:test";

import { AiErrorCode } from "@agent-harness/core/ErrorCodes";
import {
  TERMINAL_CHANGES,
  TERMINAL_CWD_SOURCES,
  TERMINAL_EVENT_KINDS,
  TERMINAL_INTENTS,
  TERMINAL_OPENERS,
  TERMINAL_RESTORES,
  TERMINAL_SHELL_KINDS,
  TERMINAL_STATUSES,
  TerminalChange,
  TerminalCwdSource,
  TerminalEventKind,
  TerminalIntent,
  TerminalOpener,
  TerminalRestore,
  TerminalShellKind,
  TerminalStatus,
} from "@agent-harness/core/Terminals";
import { type HttpVerb, METHOD_LIST, Scope } from "@agent-harness/protocol";
import { ERROR_TABLE } from "@agent-harness/protocol/wire/Errors";
import * as wire from "@agent-harness/protocol/wire/Terminals";

const find = (name: string) => METHOD_LIST.find((one) => one.method === name)!;

// The contract imports no other package, so it spells the terminal vocabularies once; the core's tables are their home.
test.each([
  ["statuses", wire.TERMINAL_STATUSES, TerminalStatus, TERMINAL_STATUSES],
  ["event kinds", wire.TERMINAL_EVENT_KINDS, TerminalEventKind, TERMINAL_EVENT_KINDS],
  ["changes", wire.TERMINAL_CHANGES, TerminalChange, TERMINAL_CHANGES],
  ["cwd sources", wire.TERMINAL_CWD_SOURCES, TerminalCwdSource, TERMINAL_CWD_SOURCES],
  ["intents", wire.TERMINAL_INTENTS, TerminalIntent, TERMINAL_INTENTS],
  ["restores", wire.TERMINAL_RESTORES, TerminalRestore, TERMINAL_RESTORES],
  ["openers", wire.TERMINAL_OPENERS, TerminalOpener, TERMINAL_OPENERS],
  ["shell kinds", wire.TERMINAL_SHELL_KINDS, TerminalShellKind, TERMINAL_SHELL_KINDS],
])("the wire's %s are the core's", (_name, onWire, table, list) => {
  expect([...onWire].sort()).toEqual(Object.values(table).sort());
  expect([...list].sort()).toEqual(Object.values(table).sort());
});

describe("the methods", () => {
  test.each([
    ["terminals.create", "rest+ws", Scope.TerminalsRun, "POST", "/api/v1/harness/terminals"],
    ["terminals.list", "rest", Scope.TerminalsRead, "GET", "/api/v1/harness/terminals"],
    ["terminals.get", "rest", Scope.TerminalsRead, "GET", "/api/v1/harness/terminals/{id}"],
    ["terminals.close", "rest", Scope.TerminalsRun, "DELETE", "/api/v1/harness/terminals/{id}"],
    ["terminals.update", "rest", Scope.TerminalsRun, "PATCH", "/api/v1/harness/terminals/{id}"],
    ["terminals.resize", "rest+ws", Scope.TerminalsRun, "POST", "/api/v1/harness/terminals/{id}/resize"],
    ["terminals.shells", "rest", Scope.TerminalsRead, "GET", "/api/v1/harness/terminal-shells"],
    ["terminals.input", "ws", Scope.TerminalsRun, undefined, undefined],
    ["terminals.attach", "ws", Scope.TerminalsRun, undefined, undefined],
    ["terminals.ack", "ws", Scope.TerminalsRun, undefined, undefined],
    ["terminals.watch", "ws", Scope.TerminalsRead, undefined, undefined],
  ])("%s is %s under %s", (name, transport, scope, verb, route) => {
    const method = find(name);
    expect(method).toMatchObject({ transport, scope });
    expect(method.rest?.verb).toBe(verb as HttpVerb | undefined);
    expect(method.rest?.route).toBe(route);
  });

  test("every terminals method names a terminal scope and only codes of the error table", () => {
    const own = METHOD_LIST.filter((one) => one.method.startsWith("terminals."));
    expect(own).toHaveLength(11);
    for (const method of own) {
      expect<string[]>([Scope.TerminalsRun, Scope.TerminalsRead]).toContain(method.scope);
      for (const code of method.errors) {
        expect(ERROR_TABLE[code]).toBeDefined();
      }
    }
  });

  test.each([
    ["terminal_not_found", 404, AiErrorCode.TerminalNotFound],
    ["terminal_not_shared", 409, AiErrorCode.TerminalNotShared],
    ["terminal_cwd_invalid", 422, AiErrorCode.TerminalCwdInvalid],
    ["terminal_shell_not_found", 422, AiErrorCode.TerminalShellNotFound],
    ["terminal_limit_reached", 429, AiErrorCode.TerminalLimitReached],
    ["terminal_input_too_large", 413, AiErrorCode.TerminalInputTooLarge],
    ["terminals_not_configured", 503, AiErrorCode.TerminalsNotConfigured],
  ])("%s is a core code with status %p", (code, status, core) => {
    expect<string>(core).toBe(code);
    expect(ERROR_TABLE[code]?.status).toBe(status);
  });
});

describe("the params", () => {
  const accepts = (name: string, params: unknown): boolean => find(name).params.safeParse(params).success;

  test.each([
    ["terminals.create", { cols: 80, rows: 24 }, true],
    ["terminals.create", { cols: 80, rows: 24, session_id: "s", shell: "pwsh", idempotency_key: "k", title: "t" }, true],
    ["terminals.create", { cols: 0, rows: 24 }, false],
    ["terminals.update", { id: "t", shared: true }, true],
    ["terminals.update", { id: "t", title: "" }, false],
    ["terminals.update", { shared: true }, false],
    ["terminals.create", { rows: 24 }, false],
    ["terminals.create", { cols: 80, rows: 24, nope: 1 }, false],
    ["terminals.resize", { id: "t", cols: 100, rows: 30, intent: "claim" }, true],
    ["terminals.resize", { id: "t", cols: 100, rows: 30, intent: "steal" }, false],
    ["terminals.input", { id: "t", data_b64: "bHMK" }, true],
    ["terminals.input", { id: "t" }, false],
    ["terminals.attach", { id: "t", after: "120", restore: "tail" }, true],
    ["terminals.attach", { id: "t", restore: "all" }, false],
    ["terminals.ack", { id: "t", chars: 5000 }, true],
    ["terminals.ack", { id: "t", chars: -1 }, false],
    ["terminals.list", { status: "running" }, true],
    ["terminals.list", { status: "closed" }, false],
  ])("%s with %j is accepted: %p", (name, params, ok) => {
    expect(accepts(name, params)).toBe(ok);
  });

  test("a resize defaults to the update intent", () => {
    expect(find("terminals.resize").params.parse({ id: "t", cols: 1, rows: 1 })).toMatchObject({ intent: "update" });
  });
});

describe("the stream events", () => {
  const attach = find("terminals.attach").stream!.event;

  test.each([
    [{ kind: "output", data_b64: "aGk=", offset: 0 }, true],
    [{ kind: "resized", cols: 80, rows: 24 }, true],
    [{ kind: "exit", exit_code: 0 }, true],
    [{ kind: "exit", exit_code: null, signal: "SIGKILL" }, true],
    [{ kind: "gap", floor: 1, head: 9 }, true],
    [{ kind: "output", data_b64: "aGk=" }, false],
    [{ kind: "typed", data_b64: "aGk=" }, false],
  ])("attach event %j is accepted: %p", (event, ok) => {
    expect(attach.safeParse(event).success).toBe(ok);
  });
});
