import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { AiAgent } from "@agent-harness/agent/Agent";
import { aiAgentResponseOutputText } from "@agent-harness/agent/Response";
import { AiAgentEventKind, AiPermissionMode } from "@agent-harness/agent";
import { CodexAppServerHarness, CodexApprovalPolicy, CodexBinding, CodexSandbox } from "@agent-harness/harnesses";
import { USER } from "../agent/harnessSupport";
import { GatewayModel } from "../bdd/plugins/ModelGateway/GatewaySteps";
import { CodexModelRouteKind } from "@agent-harness/harnesses/codex/Protocol";
import { AiErrorCode, AiMessageSchema, AiRole, storedFileTextPart } from "@agent-harness/core";


const dir = mkdtempSync(join(tmpdir(), "h6-codex-"));
const stub = join(import.meta.dir, "CodexAppServerStub.ts");
afterAll(() => rmSync(dir, { recursive: true, force: true }));

async function turn(mode: string, approver: boolean): Promise<{ answer: string; outcome: string; decision: string | null }> {
  const decisionFile = join(dir, `${mode}-${approver}.txt`);
  const harness = new CodexAppServerHarness({ cwd: dir, command: [process.execPath, stub, mode, decisionFile] });
  const model = new GatewayModel([]);
  const agent = new AiAgent("worker", { model: "x:y", client: model, harness, instructions: "Be brief.", approver: async () => approver } as never);
  const response = await agent.request("clean up", { caller: USER });
  return {
    answer: aiAgentResponseOutputText(response) ?? "",
    outcome: String((response as unknown as { status?: unknown }).status ?? ""),
    decision: existsSync(decisionFile) ? readFileSync(decisionFile, "utf-8") : null,
  };
}

describe("codex over a scripted app-server", () => {
  test.each(["steer", "stale"])("applies only the matching turn/steer acknowledgment (%s)", async mode => {
    const recorded = join(dir, mode + ".json");
    const harness = new CodexAppServerHarness({ cwd: dir, command: [process.execPath, stub, mode, recorded] });
    const agent = new AiAgent("worker", { model: "x:y", client: new GatewayModel([]), harness, approver: async () => false } as never);
    try {
      const run = agent.request("begin", { caller: USER });
      const applied: string[] = [];
      for await (const event of run) {
        if (!("kind" in event)) continue;
        if (event.kind === AiAgentEventKind.ModelRequested) run.inject("focus here", { by: USER, ref: "correction" });
        if (event.kind === AiAgentEventKind.ControlApplied && event.ref) applied.push(event.ref);
      }
      expect(applied).toEqual(mode === "steer" ? ["correction"] : []);
      const response = await run;
      expect(JSON.parse(readFileSync(recorded, "utf8"))).toEqual({
        threadId: "thr_1", expectedTurnId: "turn_1", input: [{ type: "text", text: "focus here" }],
      });
      expect(response.context?.turn.messages.filter(m => JSON.stringify(m.content).includes("focus here"))).toHaveLength(mode === "steer" ? 1 : 0);
    } finally { harness.stop(); }
  }, 10000);

  test.each([CodexModelRouteKind.Account, CodexModelRouteKind.Gateway])("reports quota only on the account route: %s", async kind => {
    const codexRoute = kind === CodexModelRouteKind.Account ? { kind, modelId: "native-one" } : { kind, address: "x:y" };
    const harness = new CodexAppServerHarness({ cwd: dir, command: [process.execPath, stub, "quota"], options: { codexRoute } });
    const readings: number[] = [];
    harness.observeAccountUsage((_runtime, account) => {
      expect(account).toBe("fixture@example.test");
      return usage => readings.push(...usage.windows.map(window => window.usedPercent));
    });
    try {
      const agent = new AiAgent("worker", { model: "native-one", client: new GatewayModel([]), harness, approver: async () => false } as never);
      expect((await agent.request("answer", { caller: USER })).status).toBe("completed");
      expect(readings).toEqual(kind === CodexModelRouteKind.Account ? [42] : []);
    } finally { harness.stop(); }
  }, 20_000);

  test("an unadvertised reasoning choice is refused before a turn starts", async () => {
    const harness = new CodexAppServerHarness({ cwd: dir, command: [process.execPath, stub, "account"], options: { codexRoute: { kind: CodexModelRouteKind.Account, modelId: "native-two" } } });
    expect(await harness.textSettings("native-two", { reasoning: "high" })).toMatchObject({ code: AiErrorCode.InvalidRequest });
  }, 20_000);
  test.each([
    { requested: "high", sent: "high" },
    { requested: "xhigh", sent: "max" },
    { requested: "max", sent: "max" },
    { requested: "ultra", sent: "ultra" },
    { requested: "persistent", sent: "persistent" },
    { requested: "off", sent: "none" },
    { requested: undefined, sent: undefined },
  ])("account effort $requested reaches turn/start as $sent", async ({ requested, sent }) => {
    const recorded = join(dir, `effort-${requested}.json`);
    const harness = new CodexAppServerHarness({ cwd: dir, command: [process.execPath, stub, "account", recorded], options: { codexRoute: { kind: CodexModelRouteKind.Account, modelId: "native-one" } } });
    try {
      const agent = new AiAgent("worker", { model: "native-one", client: new GatewayModel([]), harness, approver: async () => false } as never);
      const response = await agent.request("answer", { caller: USER, settings: { generation: { text: { reasoning: requested } } } });
      expect(response.status).toBe("completed");
      expect(JSON.parse(readFileSync(`${recorded}.turn.json`, "utf8")).effort).toBe(sent);
    } finally { harness.stop(); }
  }, 20_000);

  test("account turns bypass gateway settings and send the turn's native model", async () => {
    const recorded = join(dir, "native-thread.json");
    const harness = new CodexAppServerHarness({ cwd: dir, command: [process.execPath, stub, "account", recorded], options: { codexRoute: { kind: CodexModelRouteKind.Account, modelId: "initial-native" } } });
    const noGateway = { textSettings: () => { throw new Error("Gateway settings used"); }, resolve: () => { throw new Error("Gateway used"); } };
    try {
      const agent = new AiAgent("worker", { model: "selected-native", client: noGateway, harness, approver: async () => false } as never);
      const response = await agent.request("answer without tools", { caller: USER });
      expect(response.status).toBe("completed");
      expect(JSON.parse(readFileSync(recorded, "utf8"))).toMatchObject({ model: "selected-native", modelProvider: "openai" });
    } finally { harness.stop(); }
  }, 20_000);

  test.each([
    { label: "full access", mode: AiPermissionMode.Bypass, sandbox: CodexSandbox.DangerFullAccess, approvalPolicy: CodexApprovalPolicy.Never },
    { label: "auto", mode: AiPermissionMode.Auto, sandbox: CodexSandbox.WorkspaceWrite, approvalPolicy: CodexApprovalPolicy.OnRequest },
    { label: "manual", mode: AiPermissionMode.Manual, sandbox: CodexSandbox.WorkspaceWrite, approvalPolicy: CodexApprovalPolicy.Untrusted },
    { label: "autonomous", mode: AiPermissionMode.Autonomous, sandbox: CodexSandbox.DangerFullAccess, approvalPolicy: CodexApprovalPolicy.Never },
  ])("a progressive session with $label asks the app-server for $sandbox with approval $approvalPolicy", async ({ label, mode, sandbox, approvalPolicy }) => {
    const recorded = join(dir, `progressive-${label.replace(" ", "-")}.json`);
    const harness = new CodexAppServerHarness({ cwd: dir, command: [process.execPath, stub, "thread", recorded] });
    try {
      const agent = new AiAgent("worker", {
        model: "x:y",
        client: new GatewayModel([]),
        harness,
        instructions: "Be brief.",
        approver: async () => false,
        progressive: true,
        settings: { permissions: { mode } },
      } as never);
      const response = await agent.request("work", { caller: USER });
      expect(response.status).toBe("completed");
    } finally {
      harness.stop();
    }
    expect(JSON.parse(readFileSync(recorded, "utf8"))).toMatchObject({ sandbox, approvalPolicy });
  }, 60_000);

  test("a turn: handshake, streamed text, the answer", async () => {
    const result = await turn("text", true);
    expect(result.answer).toBe("all done");
    expect(result.outcome).toBe("completed");
  }, 60_000);

  test("a pasted text attachment is inlined in the turn input", async () => {
    const recorded = join(dir, "attachment-turn.json");
    const harness = new CodexAppServerHarness({ cwd: dir, command: [process.execPath, stub, "account", recorded], options: { codexRoute: { kind: CodexModelRouteKind.Account, modelId: "native-one" } } });
    try {
      const agent = new AiAgent("worker", { model: "native-one", client: new GatewayModel([]), harness, approver: async () => false } as never);
      agent.resolveFilesWith({
        async resolve(ref, capabilities) {
          return storedFileTextPart({ name: "pasted-text.txt", mediaType: ref.mediaType }, "pasted fixture", capabilities);
        },
      });
      const response = await agent.request(
        AiMessageSchema.parse({
          role: AiRole.USER,
          content: [
            { kind: "text", text: "read [pasted-text.txt](attachment:file_1)" },
            { kind: "file", mediaType: "text/plain", name: "pasted-text", source: { kind: "stored_file", fileId: "file_1", sha256: "a".repeat(64) } },
          ],
        }),
        { caller: USER },
      );
      expect(response.status).toBe("completed");
      const started = JSON.parse(readFileSync(`${recorded}.turn.json`, "utf8")) as { input: { type: string; text: string }[] };
      expect(started.input[0]?.text).toContain('read pasted-text.txt\n<file name="pasted-text.txt" media_type="text/plain">\npasted fixture\n</file>');
      expect(started.input[0]?.text).not.toContain("](attachment:");
    } finally {
      harness.stop();
    }
  }, 20_000);
  test.each([
    { mode: "patch", isError: false, says: ["output: applied notes.txt", "--- a/notes.txt"] },
    { mode: "patch-fail", isError: true, says: ["status: failed", "Failed to find expected lines in notes.txt"] },
  ])("a native file change ($mode) reaches the transcript", async ({ mode, isError, says }) => {
    const harness = new CodexAppServerHarness({ cwd: dir, command: [process.execPath, stub, mode] });
    try {
      const agent = new AiAgent("worker", { model: "x:y", client: new GatewayModel([]), harness, instructions: "Be brief.", approver: async () => false } as never);
      const response = await agent.request("patch the notes", { caller: USER });
      expect(response.status).toBe("completed");
      const result = response.output.flatMap((message) => message.content).find((part) => part.kind === "tool_result");
      expect(result?.isError).toBe(isError);
      for (const said of says) {
        expect(result?.output ?? "").toContain(said);
      }
    } finally {
      harness.stop();
    }
  }, 60_000);

  test.each(["signed-out", "api-key"])("%s cannot start a subscription turn", async (mode) => {
    const harness = new CodexAppServerHarness({ cwd: dir, command: [process.execPath, stub, mode], options: { codexRoute: { kind: CodexModelRouteKind.Account, modelId: "native-one" } } });
    try {
      const agent = new AiAgent("worker", { model: "native-one", client: new GatewayModel([]), harness, approver: async () => false } as never);
      const response = await agent.request("answer", { caller: USER });
      expect(response.status).toBe("failed");
    } finally { harness.stop(); }
  }, 20_000);

  const approvals: [string, boolean, string][] = [
    ["a yes is answered accept", true, "accept"],
    ["a no is answered decline", false, "decline"],
  ];
  for (const [name, approver, decision] of approvals) {
    test(name, async () => {
      const result = await turn("approve", approver);
      expect(result.decision).toBe(decision);
    }, 60_000);
  }

  test("a server that dies mid-turn ends the turn failed", async () => {
    const result = await turn("die", true);
    expect(result.outcome).toBe("failed");
  }, 60_000);

  test("the binding starts the app-server", () => {
    expect(new CodexBinding().argv({} as never, {} as never, {})[0]).toBe("app-server");
  });
});
