import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { AiAgent } from "@agent-harness/agent/Agent";
import { aiAgentResponseOutputText } from "@agent-harness/agent/Response";
import { CodexAppServerHarness, CodexBinding } from "@agent-harness/harnesses";
import { USER } from "../agent/harnessSupport";
import { GatewayModel } from "../bdd/plugins/ModelGateway/GatewaySteps";

// The harness against a scripted app-server (CodexAppServerStub.ts), offline: the handshake, streamed text, one approval
// answered each way, and a server that dies mid-turn.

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
  test("a turn: handshake, streamed text, the answer", async () => {
    const result = await turn("text", true);
    expect(result.answer).toBe("all done");
    expect(result.outcome).toBe("completed");
  }, 60_000);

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
