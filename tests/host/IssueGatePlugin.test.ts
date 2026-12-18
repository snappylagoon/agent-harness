import { afterAll, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

import { HookDecisionKind, HookDispatcher, HookEvent } from "@agent-harness/agent";
import type { HookPayload } from "@agent-harness/agent";
import { IssueState } from "@agent-harness/core";
import { PluginCapability, bootHarness } from "@agent-harness/kernel";
import type { IHookLookupSource, IHookLookups } from "@agent-harness/kernel";
import { ISSUE_GATE_MATCHER, issueGateDecision } from "@agent-harness/plugin-issue-gate";

import { CATALOG_DELEGATE_PREFIX } from "../../packages/host/src/BoundAgent";
import { BUILTIN_HOOKS, issueBeforeDelegationDecision } from "../../packages/host/src/BuiltinHooks";
import type { DelegationIssueLookupFn } from "../../packages/host/src/BuiltinHooks";
import { mountPluginHooks } from "../../packages/host/src/PluginHooks";

// The issue-first guard as a bundled plugin (docs/ISSUES.md) decides exactly like the core guard it replaces: one table runs on both.

const states: Record<number, IssueState> = { 1: IssueState.Open, 2: IssueState.InProgress, 3: IssueState.Closed };

/** The board of one project chat: issue 1 is open, 2 in progress, 3 closed. Session "plain" has no project, "broken" throws. */
const lookup: DelegationIssueLookupFn = async (sessionId, number) => {
  if (sessionId === "plain") {
    return { project: false, state: null };
  }
  if (sessionId === "broken") {
    throw new Error("storage is down");
  }
  return { project: true, state: states[number] ?? null };
};

const lookupsOf = (sessionId: string): IHookLookups => ({
  getIssue: async (number) => {
    if (sessionId === "broken") {
      throw new Error("storage is down");
    }
    const status = states[number];
    return status === undefined ? null : { id: `i${number}`, number, title: "t", status };
  },
  listIssues: async () => [],
  getSession: async () => {
    if (sessionId === "broken") {
      throw new Error("storage is down");
    }
    return sessionId === "plain" ? { id: sessionId } : { id: sessionId, projectId: "p1" };
  },
  getProject: async () => null,
});

const CASES: readonly (readonly [name: string, session: string, toolInput: unknown, blocked: boolean, reason: string | null])[] = [
  ["missing", "chat", {}, false, null],
  ["null", "chat", { issue: null }, false, null],
  ["zero", "chat", { issue: 0 }, true, "issue_write"],
  ["a string", "chat", { issue: "1" }, true, "issue_write"],
  ["a fraction", "chat", { issue: 1.5 }, true, "issue_write"],
  ["unknown number", "chat", { issue: 9 }, true, "no issue #9"],
  ["closed", "chat", { issue: 3 }, true, "closed"],
  ["open", "chat", { issue: 1 }, false, null],
  ["in progress", "chat", { issue: 2 }, false, null],
  ["a chat with no project", "plain", {}, false, null],
  ["a run with no session", "none", {}, false, null],
  ["a lookup that throws", "broken", { issue: 1 }, true, "storage is down"],
];

describe.each([
  ["core guard", (session: string, toolInput: unknown) => issueBeforeDelegationDecision({ toolInput, sessionId: session === "none" ? null : session, lookup })],
  ["plugin", (session: string, toolInput: unknown) => issueGateDecision({ toolInput, sessionId: session === "none" ? null : session, lookups: lookupsOf(session) })],
] as const)("%s", (_who, decide) => {
  test.each(CASES)("%s", async (_name, session, toolInput, blocked, reason) => {
    const out = await decide(session, toolInput);
    expect(out?.decision ?? null).toBe(blocked ? HookDecisionKind.Block : null);
    if (reason !== null) {
      expect(out?.reason).toContain(reason);
    }
  });
});

test("the plugin's block reasons equal the core guard's, byte for byte", async () => {
  for (const [, session, toolInput, blocked] of CASES.filter((row) => row[3] && row[1] !== "broken")) {
    expect((await issueGateDecision({ toolInput, sessionId: session, lookups: lookupsOf(session) }))?.reason).toBe((await issueBeforeDelegationDecision({ toolInput, sessionId: session, lookup }))?.reason);
    expect(blocked).toBe(true);
  }
});

test("its matcher is the host's catalog delegate prefix", () => {
  expect(ISSUE_GATE_MATCHER).toBe(`${CATALOG_DELEGATE_PREFIX}*`);
});

describe("through the real path", () => {
  const dir = mkdtempSync(join(tmpdir(), "issue-gate-"));
  afterAll(() => rmSync(dir, { recursive: true, force: true }));
  const source: IHookLookupSource = (scope) => lookupsOf(scope.sessionId);
  const base = { session_id: "chat", tenant: "t1", turn_id: "t", at: "2031-05-06T07:08:09.000Z", seq: 1, event: HookEvent.PreToolUse, tool_use_id: "u", step: 1, access: null } as const;
  const payload = (tool: string, input: Record<string, unknown>): HookPayload => ({ ...base, tool_name: tool, tool_input: input }) as unknown as HookPayload;

  async function world(allow: Record<string, string[]> | undefined, module = "@agent-harness/plugin-issue-gate/IssueGate") {
    const dispatcher = new HookDispatcher();
    for (const hook of BUILTIN_HOOKS) {
      dispatcher.register(hook);
    }
    const kernel = await bootHarness({
      plugins: [{ id: "gate", module }],
      baseUrl: import.meta.url,
      reload: { cacheDir: dir },
      ...(allow === undefined ? {} : { allow }),
    });
    const stop = mountPluginHooks(kernel, dispatcher, () => true, source);
    return { dispatcher, kernel, stop };
  }

  test("with a grant: after the built-ins, it blocks a delegate with an unknown issue, and a non-delegate tool never reaches it", async () => {
    const { dispatcher, kernel, stop } = await world({ gate: [PluginCapability.HooksGate] });
    const ids = dispatcher.hooks().map((spec) => spec.id);
    expect(ids).toEqual([...BUILTIN_HOOKS.map((hook) => hook.id), "plugin:gate:issue_before_delegation"]);
    const blocked = await dispatcher.gate(HookEvent.PreToolUse, payload(`${CATALOG_DELEGATE_PREFIX}builder`, { task: "x", issue: 9 }));
    expect(blocked.decision).toBe(HookDecisionKind.Block);
    expect((await dispatcher.gate(HookEvent.PreToolUse, payload(`${CATALOG_DELEGATE_PREFIX}builder`, { task: "x", issue: 1 }))).decision).not.toBe(HookDecisionKind.Block);
    const other = await dispatcher.gate(HookEvent.PreToolUse, payload("file_read", { op: "read", path: "a", issue: 9 }));
    expect(other.decision).not.toBe(HookDecisionKind.Block);
    stop();
    await kernel.dispose();
  }, 60_000);

  test("with no grant: nothing is registered", async () => {
    const { dispatcher, kernel, stop } = await world(undefined, pathToFileURL(join(import.meta.dir, "../../packages/plugin-issue-gate/src/IssueGate.ts")).href);
    expect(dispatcher.hooks().map((spec) => spec.id)).toEqual(BUILTIN_HOOKS.map((hook) => hook.id));
    stop();
    await kernel.dispose();
  }, 60_000);
});
