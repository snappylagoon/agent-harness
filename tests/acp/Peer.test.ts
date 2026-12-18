import { describe, expect, it } from "bun:test";
import {
  ACP_PROTOCOL_VERSION,
  AcpAgentMethod,
  AcpAgentNotification,
  AcpClientMethod,
  AcpClientNotification,
  AcpContentBlockType,
  AcpPermissionOptionKind,
  AcpPermissionOutcome,
  AcpSessionUpdateKind,
  AcpStopReason,
  isAcpSessionUpdate,
  parseAcpSessionUpdate,
  type AcpPromptResult,
  type AcpSessionUpdateParams,
} from "../../packages/acp/src";
import { AcpPeerRole, connectScriptedAcpPeer, matchesPartial, replayJsonl, step, type PeerStep } from "../../packages/acp/src/testing";

const text = (t: string) => ({ type: AcpContentBlockType.Text, text: t });
const chunk = (t: string) => ({ sessionId: "s1", update: { sessionUpdate: AcpSessionUpdateKind.AgentMessageChunk, content: text(t) } });

describe("matchesPartial", () => {
  const table: [string, unknown, unknown, boolean][] = [
    ["extra keys are fine", { a: 1, b: 2 }, { a: 1 }, true],
    ["missing key", { b: 2 }, { a: 1 }, false],
    ["array length matters", [1, 2], [1], false],
    ["nested", { a: { b: [1, { c: 3, d: 4 }] } }, { a: { b: [1, { c: 3 }] } }, true],
    ["predicate", 5, (v: unknown) => (v as number) > 3, true],
  ];
  for (const [name, actual, expected, result] of table) it(name, () => expect(matchesPartial(actual, expected)).toBe(result));
});

describe("scripted peer as the AGENT (fake vendor agent)", () => {
  it("initialize, session/new, prompt with updates, permission request and stopReason", async () => {
    const answers: unknown[] = [];
    const script: PeerStep[] = [
      step.expect(AcpAgentMethod.Initialize, { protocolVersion: ACP_PROTOCOL_VERSION }, { reply: { protocolVersion: ACP_PROTOCOL_VERSION, agentCapabilities: { loadSession: true } } }),
      step.expect(AcpAgentMethod.SessionNew, { cwd: "/w" }, { reply: (p: unknown) => ({ sessionId: `s-${(p as { cwd: string }).cwd}` }) }),
      step.expect(AcpAgentMethod.SessionPrompt, { sessionId: "s-/w", prompt: [{ type: AcpContentBlockType.Text, text: "hi" }] }, { label: "prompt" }),
      step.notify(AcpClientNotification.SessionUpdate, chunk("he")),
      step.notify(AcpClientNotification.SessionUpdate, chunk("llo")),
      step.request(AcpClientMethod.SessionRequestPermission, { sessionId: "s1", toolCall: { toolCallId: "t1" }, options: [{ optionId: "a", name: "Allow", kind: AcpPermissionOptionKind.AllowOnce }] }, {
        result: { outcome: { outcome: AcpPermissionOutcome.Selected, optionId: "a" } },
        onAnswer: (a) => answers.push(a),
      }),
      step.reply({ stopReason: AcpStopReason.EndTurn }, "prompt"),
    ];
    const { peer, connection } = connectScriptedAcpPeer({ role: AcpPeerRole.Agent, script });
    const updates: AcpSessionUpdateParams[] = [];
    connection.onNotification(AcpClientNotification.SessionUpdate, (p) => {
      const u = parseAcpSessionUpdate(p);
      if (u) updates.push(u);
    });
    connection.onRequest(AcpClientMethod.SessionRequestPermission, () => ({ outcome: { outcome: AcpPermissionOutcome.Selected, optionId: "a" } }));

    await connection.request(AcpAgentMethod.Initialize, { protocolVersion: ACP_PROTOCOL_VERSION });
    const { sessionId } = await connection.request<{ sessionId: string }>(AcpAgentMethod.SessionNew, { cwd: "/w", mcpServers: [] });
    const result = await connection.request<AcpPromptResult>(AcpAgentMethod.SessionPrompt, { sessionId, prompt: [text("hi")] });

    expect(result.stopReason).toBe(AcpStopReason.EndTurn);
    expect(updates.map((u) => isAcpSessionUpdate(u.update, AcpSessionUpdateKind.AgentMessageChunk) && u.update.content)).toEqual([text("he"), text("llo")]);
    expect(answers).toHaveLength(1);
    await peer.done();
  });

  it("reports an unexpected method and answers it so the client does not hang", async () => {
    const { peer, connection } = connectScriptedAcpPeer({ role: AcpPeerRole.Agent, script: [step.expect(AcpAgentMethod.Initialize, undefined, { reply: {} })] });
    await expect(connection.request(AcpAgentMethod.SessionNew, {})).rejects.toThrow();
    await expect(peer.done()).rejects.toThrow(/expected initialize, got session\/new/);
  });

  it("reports an unmet step on timeout", async () => {
    const { peer } = connectScriptedAcpPeer({ role: AcpPeerRole.Agent, script: [step.expect(AcpAgentMethod.Initialize)] });
    await expect(peer.done(30)).rejects.toThrow(/unmet step 0: expect initialize/);
  });

  it("close step ends the connection and delay waits", async () => {
    const { peer, connection } = connectScriptedAcpPeer({ role: AcpPeerRole.Agent, script: [step.delay(10), step.close()] });
    await peer.done();
    await new Promise((r) => setTimeout(r, 10));
    expect(connection.state.phase).toBe("closed");
  });
});

describe("scripted peer as the CLIENT (fake editor)", () => {
  it("drives an agent connection through the same flow", async () => {
    const results: unknown[] = [];
    const script: PeerStep[] = [
      step.request(AcpAgentMethod.Initialize, { protocolVersion: ACP_PROTOCOL_VERSION }, { result: { protocolVersion: ACP_PROTOCOL_VERSION }, onAnswer: (a) => results.push(a.result) }),
      step.request(AcpAgentMethod.SessionNew, { cwd: "/w", mcpServers: [] }, { result: { sessionId: "s1" } }),
      step.request(AcpAgentMethod.SessionPrompt, { sessionId: "s1", prompt: [text("hi")] }, { result: { stopReason: AcpStopReason.EndTurn } }),
      step.expect(AcpClientNotification.SessionUpdate, { sessionId: "s1" }),
    ];
    const { peer, connection } = connectScriptedAcpPeer({ role: AcpPeerRole.Client, script });
    connection.onRequest(AcpAgentMethod.Initialize, () => ({ protocolVersion: ACP_PROTOCOL_VERSION }));
    connection.onRequest(AcpAgentMethod.SessionNew, () => ({ sessionId: "s1" }));
    connection.onRequest(AcpAgentMethod.SessionPrompt, () => {
      connection.notify(AcpClientNotification.SessionUpdate, chunk("x"));
      return { stopReason: AcpStopReason.EndTurn };
    });
    await peer.done();
    expect(results).toEqual([{ protocolVersion: ACP_PROTOCOL_VERSION }]);
  });

  it("flags a wrong answer", async () => {
    const { peer, connection } = connectScriptedAcpPeer({
      role: AcpPeerRole.Client,
      script: [step.request(AcpAgentMethod.SessionNew, {}, { result: { sessionId: "s1" } })],
    });
    connection.onRequest(AcpAgentMethod.SessionNew, () => ({ sessionId: "other" }));
    await expect(peer.done()).rejects.toThrow(/does not match/);
  });
});

describe("replayJsonl", () => {
  const frames = [
    { jsonrpc: "2.0", id: 0, method: AcpAgentMethod.Initialize, params: { protocolVersion: 1 } },
    { jsonrpc: "2.0", id: 0, result: { protocolVersion: 1 } },
    { jsonrpc: "2.0", id: 1, method: AcpAgentMethod.SessionPrompt, params: { sessionId: "s1", prompt: [] } },
    { jsonrpc: "2.0", method: AcpClientNotification.SessionUpdate, params: chunk("hey") },
    { jsonrpc: "2.0", id: 9, method: AcpClientMethod.SessionRequestPermission, params: { sessionId: "s1" } },
    { jsonrpc: "2.0", id: 9, result: { outcome: { outcome: AcpPermissionOutcome.Cancelled } } },
    { jsonrpc: "2.0", id: 1, result: { stopReason: AcpStopReason.Cancelled } },
    { jsonrpc: "2.0", method: AcpAgentNotification.SessionCancel, params: { sessionId: "s1" } },
  ];

  it("plays raw frames as the agent, inferring the direction", async () => {
    const lines = ["# a recorded session", ...frames.map((f) => JSON.stringify(f))];
    const { peer, connection } = connectScriptedAcpPeer({ role: AcpPeerRole.Agent, script: replayJsonl(lines, AcpPeerRole.Agent) });
    connection.onRequest(AcpClientMethod.SessionRequestPermission, () => ({ outcome: { outcome: AcpPermissionOutcome.Cancelled } }));
    connection.onNotification(AcpClientNotification.SessionUpdate, () => undefined);
    await connection.request(AcpAgentMethod.Initialize, { protocolVersion: 1 });
    const result = await connection.request<AcpPromptResult>(AcpAgentMethod.SessionPrompt, { sessionId: "s1", prompt: [] });
    connection.notify(AcpAgentNotification.SessionCancel, { sessionId: "s1" });
    expect(result.stopReason).toBe(AcpStopReason.Cancelled);
    await peer.done();
  });

  it("accepts tagged lines (direction from the peer's side)", () => {
    const steps = replayJsonl(
      [
        JSON.stringify({ direction: "in", message: frames[0] }),
        JSON.stringify({ direction: "out", line: JSON.stringify(frames[1]) }),
      ],
      AcpPeerRole.Agent,
    );
    expect(steps.map((s) => s.kind)).toEqual(["expect", "reply"]);
  });

  it("rejects a line that is not a JSON-RPC frame", () => {
    expect(() => replayJsonl(['{"a":1}'], AcpPeerRole.Agent)).toThrow(/not a JSON-RPC frame/);
  });

});
