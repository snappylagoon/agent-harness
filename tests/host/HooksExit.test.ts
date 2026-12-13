import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { AiAgent } from "@agent-harness/agent/Agent";
import { HookDecisionKind, HookDispatcher, HookEvent } from "@agent-harness/agent";
import type { HookPayload } from "@agent-harness/agent";
import { AiCallerSchema } from "@agent-harness/core/Caller";
import { createHost } from "@agent-harness/host";
import type { IHost } from "@agent-harness/host";
import { StaticAgentSource } from "@agent-harness/sessions/Agents";
import { ScriptedGenerator, answer, chatSaid, toolCall } from "../agent/EngineSupport";

const caller = AiCallerSchema.parse({ id: "ann" });
const dirs: string[] = [];
const hosts: IHost[] = [];

/** A host whose one agent is a lead that delegates to `researcher` (a scripted model of its own), with `hooks` shared. */
async function open(lead: ScriptedGenerator, worker: ScriptedGenerator, hooks: HookDispatcher): Promise<IHost> {
  const dir = mkdtempSync(join(tmpdir(), "host-hooks-exit-"));
  dirs.push(dir);
  const researcher = new AiAgent("researcher", { model: "test:m", client: worker });
  const agent = new AiAgent("lead", {
    model: "test:m",
    client: lead,
    delegates: [{ name: "researcher", description: "Finds things out.", agent: researcher }],
  });
  const host = await createHost({
    plugins: [
      { id: "clock", module: "@agent-harness/plugin-clock/Manual", options: { start: "2031-05-06T07:08:09Z" } },
      { id: "storage", module: "@agent-harness/plugin-storage/Storage", options: { url: `libsql:${dir.replaceAll("\\", "/")}/host.db` } },
      { id: "fake", module: "@agent-harness/plugin-providers/Fake", options: { replies: ["unused"] } },
      { id: "own", module: "@agent-harness/plugin-harnesses/AgentHarness" },
      { id: "router", module: "@agent-harness/plugin-harnesses/Router" },
    ] as never,
    agents: new StaticAgentSource(() => agent),
    hooks,
  });
  hosts.push(host);
  return host;
}

afterEach(async () => {
  await Promise.all(hosts.splice(0).map((host) => host.dispose()));
  for (const dir of dirs.splice(0)) {
    try {
      rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
    } catch {
      // a file the OS still holds is a temp file: left for it
    }
  }
});

describe("the exit guard through the host, with a real sub-agent", () => {
  test("the lead's turn asks stop, the delegate's turn asks subagent_stop, and a continue there keeps only the delegate going", async () => {
    const lead = new ScriptedGenerator(toolCall("researcher", { input: { task: "find it" } }), answer("lead done"));
    const worker = new ScriptedGenerator(answer("draft"), answer("final"));
    const hooks = new HookDispatcher();
    const stops: HookPayload[] = [];
    const subStops: HookPayload[] = [];
    hooks.register({ id: "lead_exit", event: HookEvent.Stop, kind: "gate", handler: (payload) => (stops.push(payload), { decision: HookDecisionKind.Allow }) });
    hooks.register({
      id: "worker_exit",
      event: HookEvent.SubagentStop,
      kind: "gate",
      matcher: "researcher",
      handler: (payload) => (subStops.push(payload), subStops.length === 1 ? { continue: true, reason: "verify the draft" } : undefined),
    });
    const host = await open(lead, worker, hooks);
    const { session } = await host.createSession({ caller, sessionType: "chat" });
    const out = await host.generate({ caller, sessionId: session.id, message: "go" });
    await hooks.idle(out.turn.id, 2000);

    // the lead ended at its own gate once, and only `stop` fired for it
    expect(stops).toHaveLength(1);
    expect(stops[0]).toMatchObject({ event: "stop", session_id: session.id, answer_text: "lead done", continues: 0 });
    // the delegate was kept going once, then ended
    expect(worker.calls).toBe(2);
    expect(chatSaid(worker.requests[1]!).at(-1)?.text).toBe("[from hook worker_exit] verify the draft");
    expect(subStops.map((payload) => [payload["continues"], payload["answer_text"]])).toEqual([
      [0, "draft"],
      [1, "final"],
    ]);
    expect(subStops[0]).toMatchObject({
      event: "subagent_stop",
      agent_name: "researcher",
      parent_session_id: session.id,
      parent_turn_id: out.turn.id,
      step: 1,
      stop_reason: "end_turn",
    });
    const child = subStops[0]!["child_session_id"];
    expect(typeof child).toBe("string");
    expect(child).not.toBe(session.id);
    expect(subStops[0]!["session_id"]).toBe(child);
  });
});

