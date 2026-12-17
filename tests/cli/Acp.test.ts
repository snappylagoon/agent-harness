import { describe, expect, test } from "bun:test";

import { COMMANDS } from "@agent-harness/cli";
import { ACP_PROTOCOL_VERSION, AcpAgentMethod, AcpClientNotification, AcpSessionUpdateKind, AcpStopReason } from "@agent-harness/acp";
import { AcpPeerRole, createScriptedAcpPeer, step } from "@agent-harness/acp/testing";

import { SERVER, cli, feed } from "./Support";
import { acpRun } from "./AcpSupport";

// `agha acp`: standard input and output carry ACP frames. The host is tested in tests/acp-agent; here is the command around it.

describe("agha acp: the command", () => {
  test("is in the table and in the help", async () => {
    expect(COMMANDS.some((command) => command.path.join(" ") === "acp")).toBe(true);
    expect((await cli(["--help"])).out).toContain("acp");
  });

  test.each([
    ["an extra argument", ["acp", "extra", ...SERVER]],
    ["no standard input stream", ["acp", ...SERVER]],
  ])("is a usage error with %s", async (_name, argv) => {
    const ran = await cli(argv);
    expect(ran.code).toBe(2);
    expect(ran.out).toBe("");
  });
});

describe("agha acp: one prompt over a fake client", () => {
  test("initialize, session/new, session/prompt streams a text delta and ends with end_turn, and standard output has frames only", async () => {
    const script = {
      "projects.add": { id: "prj_1" },
      "sessions.create": { session: { id: "ses_1" }, timeline: {}, created: true },
      "turns.start": { request: {}, turn: { id: "trn_1", state: "pending" }, queued: false, waitingOn: null, created: true },
    };
    const events = [
      { kind: "model.delta", messageId: "m1", delta: { kind: "text", text: "hello" } },
      { kind: "turn.ended", state: "final_answer" },
    ];
    let promptDone = false;
    const { peer, duplex } = createScriptedAcpPeer({
      role: AcpPeerRole.Client,
      script: [
        step.request(AcpAgentMethod.Initialize, { protocolVersion: ACP_PROTOCOL_VERSION }),
        step.request(AcpAgentMethod.SessionNew, { cwd: process.cwd(), mcpServers: [] }),
        step.request(AcpAgentMethod.SessionPrompt, { sessionId: "ses_1", prompt: [{ type: "text", text: "hi" }] }, {
          result: { stopReason: AcpStopReason.EndTurn },
          onAnswer: () => void (promptDone = true),
        }),
        step.expect(AcpClientNotification.SessionUpdate, { update: { sessionUpdate: AcpSessionUpdateKind.AgentMessageChunk, content: { text: "hello" } } }),
        step.close(),
      ],
    });
    const run = acpRun(duplex);
    const ran = await cli(["acp", ...SERVER], { script, streams: { "turns.follow": events.map((e, i) => feed(i + 1, e)) }, ...run.options });
    await peer.done();
    expect(promptDone).toBe(true);
    expect(ran.code).toBe(0);
    expect(ran.out.split("\n").filter((line) => line !== "").every((line) => (JSON.parse(line) as { jsonrpc: string }).jsonrpc === "2.0")).toBe(true);
  });
});
