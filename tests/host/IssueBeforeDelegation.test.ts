import { describe, expect, test } from "bun:test";

import { HookDecisionKind, HookDispatcher, HookEvent } from "@agent-harness/agent";
import { IssueState } from "@agent-harness/core";

import { CATALOG_DELEGATE_PREFIX } from "../../packages/host/src/BoundAgent";
import { BUILTIN_HOOK_IDS, issueBeforeDelegationDecision, issueBeforeDelegationHook } from "../../packages/host/src/BuiltinHooks";
import type { DelegationIssueLookupFn } from "../../packages/host/src/BuiltinHooks";

/** The board of one project chat: issue 1 is open, 2 in progress, 3 closed; no other exists. */
const lookup: DelegationIssueLookupFn = async (sessionId, number) => {
  if (sessionId === "plain") {
    return { project: false, state: null };
  }
  if (sessionId === "broken") {
    throw new Error("storage is down");
  }
  const states: Record<number, IssueState> = { 1: IssueState.Open, 2: IssueState.InProgress, 3: IssueState.Closed };
  return { project: true, state: states[number] ?? null };
};

describe("a delegation of a project chat may leave the issue out, and one it gives must be open in its project", () => {
  test.each<[string, string, unknown, boolean, string | null]>([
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
  ])("%s", async (_name, session, toolInput, blocked, reason) => {
    const out = await issueBeforeDelegationDecision({ toolInput, sessionId: session === "none" ? null : session, lookup });
    expect(out?.decision ?? null).toBe(blocked ? HookDecisionKind.Block : null);
    if (reason !== null) {
      expect(out?.reason).toContain(reason);
    }
  });
});

describe("registered on a dispatcher", () => {
  const dispatcher = new HookDispatcher();
  dispatcher.register(issueBeforeDelegationHook(lookup));
  const base = { event: "pre_tool_use", session_id: "chat", tenant: "default", turn_id: "t", at: new Date().toISOString(), seq: 1, tool_use_id: "u", step: 1, access: "read" } as const;
  const gate = async (tool: string, input: Record<string, unknown>) => await dispatcher.gate(HookEvent.PreToolUse, { ...base, tool_name: tool, tool_input: input } as never);

  test("a catalog delegate with an unknown issue is blocked, with none or an open one it goes on", async () => {
    expect((await gate(`${CATALOG_DELEGATE_PREFIX}builder`, { task: "x", issue: 9 })).decision).toBe(HookDecisionKind.Block);
    expect((await gate(`${CATALOG_DELEGATE_PREFIX}builder`, { task: "x" })).decision).not.toBe(HookDecisionKind.Block);
    expect((await gate(`${CATALOG_DELEGATE_PREFIX}builder`, { task: "x", issue: 1 })).decision).not.toBe(HookDecisionKind.Block);
  });

  test("a tool that is not a catalog delegate never reaches it", async () => {
    expect((await gate("file_read", { op: "read", path: "a" })).ran).toBe(0);
  });

  test("its id is the shared one", () => {
    expect(dispatcher.hooks().map((hook) => hook.id)).toEqual([BUILTIN_HOOK_IDS.IssueBeforeDelegation]);
  });
});
