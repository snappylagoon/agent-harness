import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { SubAgentExecutionSource, SubAgentSelectionSource, HARNESS_PREFIX } from "@agent-harness/protocol";

import { AiAgent } from "@agent-harness/agent/Agent";
import { StaticAgentSource } from "@agent-harness/sessions/Agents";

import { ScriptedGenerator, answer, toolCall } from "../agent/EngineSupport";
import { ANN, call, cleanup, startServer } from "./Support";
import type { Running } from "./Support";


let running: Running;
let leadSessionId: string;

beforeAll(async () => {
  const researcher = new AiAgent("researcher", { model: "test:m", client: new ScriptedGenerator(answer("found it")) });
  const lead = new AiAgent("lead", {
    model: "test:m",
    client: new ScriptedGenerator(toolCall("researcher", { input: { task: "find it" } }), answer("lead done")),
    delegates: [{ name: "researcher", description: "Finds things out.", agent: researcher }],
  });
  running = await startServer({ agents: new StaticAgentSource(() => lead) });
  const { session } = await running.host.createSession({ caller: ANN, sessionType: "chat" });
  leadSessionId = session.id;
  await running.host.generate({ caller: ANN, sessionId: session.id, message: "go" });
});
afterAll(cleanup);

describe("sessions.children with a real sub-agent", () => {
  test("a child carries its turn state, times, turns, tokens, cost and counts in snake_case", async () => {
    const { status, json } = await call(running, "GET", `${HARNESS_PREFIX}/sessions/${leadSessionId}/children`);
    expect(status).toBe(200);
    expect(json.data.items).toHaveLength(1);
    const child = json.data.items[0];
    expect(child).toMatchObject({
      agent_ref: "researcher",
      parent_session_id: leadSessionId,
      turn_state: "final_answer",
      turn_count: 1,
      child_count: 0,
      pending_approvals: 0,
      execution: {
        requested: { model: null, reasoning: null },
        model_source: SubAgentSelectionSource.Inherited, reasoning_source: SubAgentSelectionSource.Default,
        effective: { model: "test:m", reasoning: null, source: SubAgentExecutionSource.ResultContext },
      },
    });
    expect(typeof child.started_at).toBe("string");
    expect(typeof child.ended_at).toBe("string");
    expect(Number.isInteger(child.total_tokens)).toBe(true);
    expect(child.cost_usd === null || typeof child.cost_usd === "string").toBe(true);
  });
});

describe("sessions.delegates and top_level over the same lead", () => {
  test("the chat scope carries the task and the parent title", async () => {
    const { status, json } = await call(running, "GET", `${HARNESS_PREFIX}/delegates?session_id=${leadSessionId}`);
    expect(status).toBe(200);
    expect(json.data.items).toHaveLength(1);
    expect(json.data.items[0]).toMatchObject({ agent_ref: "researcher", parent_session_id: leadSessionId, task: "find it", pending_approvals: 0 });
    expect(json.data.items[0].parent_title === null || typeof json.data.items[0].parent_title === "string").toBe(true);
  });

  test.each([
    ["both ids", `session_id=ses_x&project_id=prj_x`],
    ["neither id", ``],
  ])("%s is invalid input", async (_name, query) => {
    const { status, json } = await call(running, "GET", `${HARNESS_PREFIX}/delegates?${query}`);
    expect(status).toBe(422);
    expect(json.error.code).toBe("invalid_input");
  });

  test.each([
    ["top_level=true", 1],
    ["top_level=false", 2],
    ["", 2],
  ])("GET /sessions?%s lists %d sessions", async (query, count) => {
    const { json } = await call(running, "GET", `${HARNESS_PREFIX}/sessions?${query}`);
    expect(json.data.items).toHaveLength(count);
  });
});

describe("sessions.mark_seen over the same lead", () => {
  test("a done delegate turns idle for the caller once seen, and viewed_at shows", async () => {
    const before = (await call(running, "GET", `${HARNESS_PREFIX}/delegates?session_id=${leadSessionId}`)).json.data.items[0];
    expect(before).toMatchObject({ agent_state: "done", agent_state_cause: null, viewed_at: null });
    const seen = await call(running, "POST", `${HARNESS_PREFIX}/sessions/${before.id}/seen`);
    expect(seen.status).toBe(200);
    expect(seen.json.data.session_id).toBe(before.id);
    const after = (await call(running, "GET", `${HARNESS_PREFIX}/delegates?session_id=${leadSessionId}`)).json.data.items[0];
    expect(after).toMatchObject({ agent_state: "idle", viewed_at: seen.json.data.viewed_at });
  });

  test("an unknown session is session_not_found", async () => {
    const { status, json } = await call(running, "POST", `${HARNESS_PREFIX}/sessions/ses_nope/seen`);
    expect(status).toBe(404);
    expect(json.error.code).toBe("session_not_found");
  });
});
