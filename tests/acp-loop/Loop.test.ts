import { describe, expect, it } from "bun:test";

import { AcpPermissionOptionKind, AcpPermissionOutcome, AcpSessionUpdateKind, AcpStopReason, createAcpPipePair } from "../../packages/acp/src";
import type { AcpRequestPermissionResult, AcpSessionUpdate } from "../../packages/acp/src";
import { ACP_DEPTH_ENV, AcpExitCode, runAcpAgent } from "../../packages/acp-agent/src";
import { AiAgentEventKind } from "../../packages/agent/src/events/Kinds";
import { AcpClient, AcpStartError, GROK_DIALECT, type AcpDialect } from "../../packages/harnesses/src/acp";
import { createFakeLocal } from "../../apps/agent-harness-client-sdk/src/testing";
import type { Script, StreamScript } from "../../apps/agent-harness-client-sdk/src/testing";

// The loop: agha's own ACP client (the one that drives Grok and Antigravity) against agha's own ACP host (`agha acp`), joined by
// two cross-wired in-memory pipes, with a scripted model (the fake server's `turns.follow` events). It runs in process on purpose:
// a child `agha acp` over real pipes needs a built entry and a live server; the command around the host is covered in tests/cli/Acp.test.ts.

const SCRIPT: Script = {
  "projects.add": { id: "prj_1" },
  "sessions.create": { session: { id: "ses_1" }, timeline: {}, created: true },
  "turns.start": { request: {}, turn: { id: "trn_1", state: "pending" }, queued: false, waitingOn: null, created: true },
  "turns.cancel": {},
  "turns.answer": { held: true, requestId: null },
  "sessions.get": { session: { id: "ses_1" } },
  "sessions.transcript": { timeline: {}, items: [], nextCursor: null },
  "sessions.settings.get": { settings: { effective: {} } },
  "sessions.settings.update": { settings: {}, changed: true },
  "mcp.session_servers.attach": { items: [], nextCursor: null },
  "mcp.session_servers.detach": { removed: [] },
  "commands.list": { items: [], nextCursor: null },
  "skills.list": { items: [], nextCursor: null },
};

type FeedStep = Record<string, unknown> | Promise<unknown>;

/** The events in order; a promise is waited for; with `hold` the feed stays open until the follow is aborted. */
function feedOf(steps: readonly FeedStep[], hold = false): NonNullable<StreamScript["turns.follow"]> {
  return (_params, request) =>
    (async function* () {
      let seq = 0;
      for (const step of steps) {
        if (step instanceof Promise) {
          await step;
          continue;
        }
        seq += 1;
        yield { cursor: String(seq), event: { v: 1, c: "commit", e: { seq, ...step } } };
      }
      if (hold) await new Promise<void>((resolve) => request.signal?.addEventListener("abort", () => resolve(), { once: true }));
    })();
}

const gate = (): { promise: Promise<void>; open: () => void } => {
  let open: () => void = () => undefined;
  const promise = new Promise<void>((resolve) => (open = resolve));
  return { promise, open };
};

const delta = (text: string) => ({ kind: AiAgentEventKind.ModelDelta, delta: { kind: "text", text } });
const ended = (state: string) => ({ kind: AiAgentEventKind.TurnEnded, state });
const approval = { kind: AiAgentEventKind.ToolApprovalRequested, askId: "approve:tu1", call: { name: "bash", toolUseId: "tu1", input: { command: "ls" } } };

/** agha's client expects the agent to list no sign-in method or the dialect's; this dialect signs in with none. */
const DIALECT: AcpDialect = { ...GROK_DIALECT, authenticateMethodId: null };

async function until(condition: () => boolean, what: string): Promise<void> {
  for (let waited = 0; !condition(); waited += 5) {
    if (waited > 2000) throw new Error(`timed out waiting for ${what}`);
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
}

function boot(options: { script?: Script; streams?: StreamScript; env?: Record<string, string>; answer?: AcpRequestPermissionResult } = {}) {
  const fake = createFakeLocal({ ...SCRIPT, ...options.script }, options.streams ?? {});
  const [agentEnd, clientEnd] = createAcpPipePair();
  const updates: AcpSessionUpdate[] = [];
  const asked: unknown[] = [];
  const lost: string[] = [];
  const notes: string[] = [];
  const exit = runAcpAgent({ client: fake.client, duplex: agentEnd, cwd: process.cwd(), env: options.env ?? {}, note: (text) => void notes.push(text), version: "1.0.0" });
  const client = AcpClient.over(clientEnd, {
    dialect: DIALECT,
    cwd: process.cwd(),
    handlers: {
      onUpdate: (update) => void updates.push(update),
      onPermission: async (params) => {
        asked.push(params);
        return options.answer ?? { outcome: { outcome: AcpPermissionOutcome.Cancelled } };
      },
      onTurnLost: (reason) => void lost.push(reason),
    },
  });
  const callsOf = (method: string) => fake.calls.filter((call) => call.method === method);
  return { client, updates, asked, lost, notes, exit, callsOf };
}

const select = (optionId: string): AcpRequestPermissionResult => ({ outcome: { outcome: AcpPermissionOutcome.Selected, optionId } });

describe("agha acp client against agha acp host", () => {
  it("a prompt streams text and ends with end_turn", async () => {
    const h = boot({ streams: { "turns.follow": feedOf([delta("hello"), ended("completed")]) } });
    await h.client.open();
    expect(await h.client.prompt("t1", "hi")).toEqual({ kind: "stopped", stopReason: AcpStopReason.EndTurn });
    expect(h.updates.map((u) => u.sessionUpdate)).toEqual([AcpSessionUpdateKind.AgentMessageChunk]);
    await h.client.close();
    expect(await h.exit).toBe(AcpExitCode.Ok);
  });

  it.each([
    ["allow once", AcpPermissionOptionKind.AllowOnce, true],
    ["reject once", AcpPermissionOptionKind.RejectOnce, false],
  ] as const)("a tool approval, %s, reaches the client and the answer reaches the server", async (_label, optionId, approved) => {
    const answered = gate();
    const h = boot({
      answer: select(optionId),
      script: { "turns.answer": () => (answered.open(), { held: true, requestId: null }) },
      streams: { "turns.follow": feedOf([approval, answered.promise, ended("completed")]) },
    });
    await h.client.open();
    expect(await h.client.prompt("t1", "run ls")).toMatchObject({ kind: "stopped", stopReason: AcpStopReason.EndTurn });
    expect(h.asked).toMatchObject([{ toolCall: { toolCallId: "tu1", title: "bash" } }]);
    expect(h.callsOf("turns.answer")[0]!.params).toMatchObject({ ask_id: "approve:tu1", approved });
    await h.client.close();
    await h.exit;
  });

  it("a cancel ends the prompt as cancelled", async () => {
    const canceled = gate();
    const h = boot({
      script: { "turns.cancel": () => (canceled.open(), {}) },
      streams: { "turns.follow": feedOf([delta("a"), canceled.promise, ended("canceled")]) },
    });
    await h.client.open();
    const open = h.client.prompt("t1", "long");
    await until(() => h.updates.some((u) => u.sessionUpdate === AcpSessionUpdateKind.AgentMessageChunk), "the first update");
    h.client.cancel("t1");
    expect(await open).toEqual({ kind: "stopped", stopReason: AcpStopReason.Cancelled });
    expect(h.callsOf("turns.cancel")).toHaveLength(1);
    await h.client.close();
    await h.exit;
  });

  it("closing the client ends the host with exit 0", async () => {
    const h = boot();
    await h.client.open();
    await h.client.close();
    expect(await h.exit).toBe(AcpExitCode.Ok);
  });

  it("the depth guard refuses to start: exit 1 and the client cannot open", async () => {
    const h = boot({ env: { [ACP_DEPTH_ENV]: "3" } });
    await expect(h.client.open()).rejects.toBeInstanceOf(AcpStartError);
    expect(await h.exit).toBe(AcpExitCode.DepthRefused);
    expect(AcpExitCode.DepthRefused).toBe(1);
    expect(h.notes.join("\n")).toContain(ACP_DEPTH_ENV);
  });
});
