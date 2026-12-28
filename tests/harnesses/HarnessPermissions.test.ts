import { describe, expect, test } from "bun:test";
import { startServing } from "@agent-harness/agent/tools/Serve";

import { AiCliHost, AiHost, AiPermissionMode, AiToolAccess } from "@agent-harness/agent";
import type { IAiHarnessServices } from "@agent-harness/agent";
import { AiToolSpecSchema } from "@agent-harness/agent/tools/Contract";
import { AiPermissionSettingsSchema } from "@agent-harness/agent/tools/Permissions";
import {
  CodexApprovalPolicy,
  CodexBinding,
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
  test.each<[string, AiPermissionMode, boolean, ReturnType<typeof antigravityPermissionsFor>]>([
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

  test("AiHost.approve rejects on approvalTimeout without ending the turn failed", async () => {
    const step = {
      ...makeStep(
        { mode: AiPermissionMode.Manual, allow: [], ask: [], deny: [], denyCommands: [], autonomous: false } as never,
        () => new Promise(() => undefined),
      ),
      approvalTimeout: 0.01,
    } as unknown as IAiHarnessServices;
    const host = new AiHost(naming, step, ["execute"]);
    const verdict = await host.approve({ toolName: "execute", input: { CommandLine: "rm -rf /tmp/x" }, toolUseId: "c1" });
    expect(verdict.allow).toBe(false);
    expect(verdict.message).toContain("approval was rejected; proceed in a different way");

    const item1 = await host.inbox.get();
    const item2 = await host.inbox.get();
    expect(item1).toMatchObject({ kind: "asked" });
    expect(item2).toMatchObject({ kind: "decided", approved: false, by: "timeout", ends: null });
    host.stash(item1 as never);
    host.stash(item2 as never);
    const [signals, ended] = host.release({ flushFor: () => [] });
    expect(ended).toBe(false);
    expect(signals.map((s) => s.signal)).toEqual(["approval_asked", "approval_decided"]);
  });

  test("AiHost.question completes with expiredQuestionResult on askTimeout without failing the tool or ending the turn", async () => {
    const { askUserQuestionSpec } = await import("@agent-harness/agent/tools/Ask");
    const qSpec = askUserQuestionSpec();
    const step = {
      ...makeStep(
        { mode: AiPermissionMode.Manual, allow: [], ask: [], deny: [], denyCommands: [], autonomous: false } as never,
        () => new Promise(() => undefined),
      ),
      askTimeout: 0.01,
      toolset: { specs: new Map([[qSpec.tool.name, qSpec]]), enabled: {}, withheld: [] },
    } as unknown as IAiHarnessServices;
    const host = new AiHost(naming, step, []);
    const outcome = await host.question(
      {
        title: "Choice",
        questions: [{ id: "q1", title: "Which?", options: [{ id: "a", title: "Option A" }] }],
      },
      "q-call-1",
    );
    expect(outcome.kind).toBe("completed");
    if (outcome.kind === "completed") {
      const parsed = JSON.parse(outcome.output) as Record<string, unknown>;
      expect(parsed).toMatchObject({ answered_by: "timeout", outcome: "expired", timed_out: true });
      expect(String(parsed["note"])).toContain("recommendation");
    }
    const item1 = await host.inbox.get();
    const item2 = await host.inbox.get();
    expect(item1).toMatchObject({ kind: "question_asked" });
    expect(item2).toMatchObject({ kind: "question_expired", toolUseId: "q-call-1" });
    host.stash(item1 as never);
    host.stash(item2 as never);
    const [signals, ended] = host.release({ flushFor: () => [] });
    expect(ended).toBe(false);
    expect(signals.map((s) => s.signal)).toEqual(["question_asked", "question_expired"]);
  });

  const writeBash = AiToolSpecSchema.parse({
    tool: { name: "bash", description: "Run a command.", inputSchema: { type: "object", properties: { command: { type: "string" } } } },
    access: AiToolAccess.Write,
  });
  const progressiveStep = (mode: AiPermissionMode, approver: IAiHarnessServices["approver"]): IAiHarnessServices => {
    const base = makeStep(AiPermissionSettingsSchema.parse({ mode }) as never, approver);
    return {
      ...base,
      serveTools: startServing,
      toolset: {
        specs: new Map([["bash", writeBash]]),
        enabled: { names: new Set(["bash"]), every: false },
        withheld: [],
        progressive: true,
        runtime: { tools: async () => [], call: async () => { throw new Error("unused"); } },
      },
    } as unknown as IAiHarnessServices;
  };

  test.each([
    ["manual", AiPermissionMode.Manual, false],
    ["auto", AiPermissionMode.Auto, false],
    ["full access", AiPermissionMode.Bypass, true],
    ["autonomous", AiPermissionMode.Autonomous, true],
  ])("a progressive hosted write in %s starts unasked only when approved automatically (%s)", (_label, mode, starts) => {
    const host = new AiHost(naming, progressiveStep(mode, async () => true), []);
    expect(host.starts("bash")).toBe(starts);
  });

  test("a progressive hosted write in Manual mode is approved by the host before it runs", async () => {
    let asked = 0;
    const invoked: string[] = [];
    const base = progressiveStep(AiPermissionMode.Manual, async () => {
      asked += 1;
      return true;
    });
    const step = {
      ...base,
      tools: { invoke: async (invocation: { tool: string }) => { invoked.push(invocation.tool); return { kind: "completed", output: "ok" }; } },
    } as unknown as IAiHarnessServices;
    const host = new AiHost(naming, step, []);
    const outcome = await host.call("bash", { command: "write fixture.txt" }, "call-1");
    expect(asked).toBe(1);
    expect(outcome.kind).toBe("completed");
    expect(invoked).toEqual(["bash"]);
  });

  test("Codex enabled_tools includes a hosted bash offered in Manual mode and keeps server-side approval", async () => {
    const binding = new CodexBinding();
    const host = new AiCliHost(binding, progressiveStep(AiPermissionMode.Manual, async () => true), []);
    try {
      const plan = await host.open();
      expect(plan.allowed).not.toContain("mcp__agha__bash");
      expect(plan.tools).toContain("mcp__agha__bash");
      const argv = binding.hostArgv(plan).join(" ");
      expect(argv).toMatch(/mcp_servers\.agha\.enabled_tools=\[[^\]]*'bash'/);
      expect(argv).toContain("mcp_servers.agha.default_tools_approval_mode=approve");
    } finally {
      await host.aclose();
    }
  });
});
