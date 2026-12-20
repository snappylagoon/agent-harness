import { describe, expect, test } from "bun:test";

import { AiHost, AiPermissionMode } from "@agent-harness/agent";
import type { IAiHarnessServices } from "@agent-harness/agent";
import {
  CodexApprovalPolicy,
  CodexSandbox,
  antigravityPermissionsFor,
  claudePermissionMode,
  codexPermissionsFor,
} from "@agent-harness/harnesses";

describe("codexPermissionsFor", () => {
  test.each([
    ["manual with unset tools (normal write-capable session/builder)", AiPermissionMode.Manual, {}, false, { approvalPolicy: CodexApprovalPolicy.Untrusted, sandbox: CodexSandbox.WorkspaceWrite }],
    ["manual with explicit non-coding tools", AiPermissionMode.Manual, { tools: [] }, false, { approvalPolicy: CodexApprovalPolicy.OnRequest, sandbox: CodexSandbox.ReadOnly }],
    ["manual with coding tools", AiPermissionMode.Manual, { tools: ["shell"] }, false, { approvalPolicy: CodexApprovalPolicy.Untrusted, sandbox: CodexSandbox.WorkspaceWrite }],
    ["auto decide", AiPermissionMode.Auto, {}, false, { approvalPolicy: CodexApprovalPolicy.OnRequest, sandbox: CodexSandbox.WorkspaceWrite }],
    ["full access (bypass_permissions)", AiPermissionMode.Bypass, {}, false, { approvalPolicy: CodexApprovalPolicy.Never, sandbox: CodexSandbox.DangerFullAccess }],
    ["autonomous", AiPermissionMode.Autonomous, {}, false, { approvalPolicy: CodexApprovalPolicy.Never, sandbox: CodexSandbox.DangerFullAccess }],
    ["read-only agent in full access stays read-only sandbox", AiPermissionMode.Bypass, { tools: ["shell"] }, true, { approvalPolicy: CodexApprovalPolicy.Never, sandbox: CodexSandbox.ReadOnly }],
    ["read-only agent in auto stays read-only sandbox", AiPermissionMode.Auto, { tools: ["shell"] }, true, { approvalPolicy: CodexApprovalPolicy.OnRequest, sandbox: CodexSandbox.ReadOnly }],
    ["read-only agent in manual stays read-only sandbox", AiPermissionMode.Manual, { tools: ["shell"] }, true, { approvalPolicy: CodexApprovalPolicy.OnRequest, sandbox: CodexSandbox.ReadOnly }],
  ])("%s", (_label, mode, options, readOnly, expected) => {
    expect(codexPermissionsFor(mode, options, ["shell", "apply_patch"], readOnly)).toEqual(expected);
  });
});

describe("claudePermissionMode", () => {
  test.each([
    ["manual", AiPermissionMode.Manual, false, "default"],
    ["auto decide", AiPermissionMode.Auto, false, "acceptEdits"],
    ["full access", AiPermissionMode.Bypass, false, "bypassPermissions"],
    ["autonomous", AiPermissionMode.Autonomous, false, "bypassPermissions"],
    ["read-only in full access stays default", AiPermissionMode.Bypass, true, "default"],
    ["read-only in auto stays default", AiPermissionMode.Auto, true, "default"],
  ])("%s -> %s", (_label, mode, readOnly, expected) => {
    expect(claudePermissionMode(mode, readOnly)).toBe(expected);
  });
});

describe("antigravityPermissionsFor", () => {
  test.each([
    ["manual", AiPermissionMode.Manual, false, { modeId: "default", skipPermissions: false }],
    ["auto decide", AiPermissionMode.Auto, false, { modeId: "auto", skipPermissions: false }],
    ["full access", AiPermissionMode.Bypass, false, { modeId: "auto", skipPermissions: true }],
    ["autonomous", AiPermissionMode.Autonomous, false, { modeId: "auto", skipPermissions: true }],
    ["read-only in full access stays default without skip", AiPermissionMode.Bypass, true, { modeId: "default", skipPermissions: false }],
    ["read-only in auto stays default", AiPermissionMode.Auto, true, { modeId: "default", skipPermissions: false }],
    ["read-only in manual stays default", AiPermissionMode.Manual, true, { modeId: "default", skipPermissions: false }],
  ])("%s", (_label, mode, readOnly, expected) => {
    expect(antigravityPermissionsFor(mode, readOnly)).toEqual(expected);
  });
});

describe("AiHost permission modes for external harness built-ins", () => {
  const naming = { cliTool: (t: string) => t, plain: (t: string) => t };
  const makeStep = (permissions: IAiHarnessServices["permissions"], approver: IAiHarnessServices["approver"]): IAiHarnessServices => ({
    toolset: { specs: new Map(), withheld: [], runtime: { tools: async () => [], call: async () => { throw new Error("unused"); } } } as never,
    approver,
    autoApprove: null,
    caller: { id: "tester" } as never,
    permissions,
    approvalTimeout: null,
    askTimeout: null,
    clock: { now: () => new Date("2026-12-18T00:00:00Z") } as never,
    cancellation: { requested: null, wait: () => new Promise(() => undefined) } as never,
    ids: () => "id-1",
  } as unknown as IAiHarnessServices);

  test.each([
    ["bypass_permissions (Full access)", { mode: AiPermissionMode.Bypass, allow: [], ask: [], deny: [], denyCommands: [], autonomous: false }],
    ["autonomous", { mode: AiPermissionMode.Autonomous, allow: [], ask: [], deny: [], denyCommands: [], autonomous: true }],
  ])("%s auto-approves built-in execute without prompting the user", async (_label, permissions) => {
    let asked = 0;
    const step = makeStep(permissions as never, async () => {
      asked += 1;
      return { kind: "approved", by: "user", reason: "ok", duration: null } as never;
    });
    const host = new AiHost(naming, step, ["execute", "edit"]);
    expect(host.refusal()).toEqual([]);
    const verdict = await host.approve({ toolName: "execute", input: { CommandLine: "git worktree list" }, toolUseId: "c1" });
    expect(verdict.allow).toBe(true);
    expect(asked).toBe(0);
  });

  test("manual mode still prompts the approver for built-in execute", async () => {
    let asked = 0;
    const step = makeStep(
      { mode: AiPermissionMode.Manual, allow: [], ask: [], deny: [], denyCommands: [], autonomous: false } as never,
      async () => {
        asked += 1;
        return true;
      },
    );
    const host = new AiHost(naming, step, ["execute"]);
    const verdict = await host.approve({ toolName: "execute", input: { CommandLine: "git worktree list" }, toolUseId: "c1" });
    expect(verdict.allow).toBe(true);
    expect(asked).toBe(1);
  });

  test("denyCommands blocks ACP execute with CommandLine even in Full access", async () => {
    let asked = 0;
    const step = makeStep(
      { mode: AiPermissionMode.Bypass, allow: [], ask: [], deny: [], denyCommands: ["git push*"], autonomous: false } as never,
      async () => {
        asked += 1;
        return true;
      },
    );
    const host = new AiHost(naming, step, ["execute"]);
    const denied = await host.approve({ toolName: "execute", input: { CommandLine: "git push origin main" }, toolUseId: "c1" });
    expect(denied.allow).toBe(false);
    expect(asked).toBe(0);
    const allowed = await host.approve({ toolName: "execute", input: { CommandLine: "git status --short" }, toolUseId: "c2" });
    expect(allowed.allow).toBe(true);
    expect(asked).toBe(0);
  });

  test("AiHost.call forwards context.conversationId into tool invocations for session-bound tools", async () => {
    const seen: (string | null | undefined)[] = [];
    const step = {
      ...makeStep(
        { mode: AiPermissionMode.Bypass, allow: [], ask: [], deny: [], denyCommands: [], autonomous: false } as never,
        async () => true,
      ),
      toolset: { specs: new Map(), enabled: {}, withheld: [] },
      tools: {
        invoke: async (invocation: { readonly conversationId?: string | null }) => {
          seen.push(invocation.conversationId);
          return { kind: "completed", output: "ok" };
        },
      },
    } as unknown as IAiHarnessServices;

    const withContext = new AiHost(naming, step, [], {
      context: { conversationId: "0418765239a2499c9cb430a1c5076d45", messages: [], turn: { messages: [] } } as never,
    });
    const out1 = await withContext.call("issue_write", { op: "create", title: "Test" }, "call-1");
    expect(out1.kind).toBe("completed");

    const withoutContext = new AiHost(naming, step, []);
    const out2 = await withoutContext.call("issue_write", { op: "create", title: "Test" }, "call-2");
    expect(out2.kind).toBe("completed");

    expect(seen).toEqual(["0418765239a2499c9cb430a1c5076d45", undefined]);
  });
});
