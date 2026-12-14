import { afterEach, expect, test } from "bun:test";
import { AiToolInvocationSchema, aiToolListEverything } from "@agent-harness/agent/tools";
import { EventType } from "@agent-harness/event-bus";
import { SessionJournal } from "@agent-harness/sessions/Journal";
import { turnServices } from "@agent-harness/sessions/TurnServices";
import { automationCatalogueTools } from "../../packages/host/src/automation/CatalogueTools";
import { ANN, cleanup, startServer } from "../api/Support";
import { seedTurn } from "../db/support";
import { AiErrorCode } from "@agent-harness/core";
import { quietChat } from "./QuietChat";
afterEach(cleanup);
const source = { name: "exact fixture", source: "// exact\r\nexport default () => '\0';\r\n", language: "typescript" };

test("registered catalogue tool uses actual generation journal and publishes only committed private facts", async () => {
  const { host } = await startServer({}, { ownHost: false });
  const { session } = await host.createSession({ caller: ANN });
  const bus = await host.bus(); const head = await bus.head();
  await host.withEnv(async env => {
    const timeline = (await env.uow.timelines.get(session.activeTimelineId!))!;
    const turn = await seedTurn(env.uow, session, timeline, 1); await env.uow.commit();
    const owner = turnServices(env, new SessionJournal(env.uow, session, turn), session.id, turn.id); owner.activate();
    const runtime = await automationCatalogueTools(session, owner.services);
    const call = (tool: string, input: Record<string, unknown>, conversationId = session.id.replaceAll("-", "")) => runtime.invoke(AiToolInvocationSchema.parse({ callId: crypto.randomUUID(), tool, input, enabled: aiToolListEverything(), caller: ANN, conversationId }));
    try {
      expect((await runtime.tools(aiToolListEverything())).map(tool => tool.tool.name)).toEqual(["automation_script_create", "automation_script_update", "automation_script_get", "automation_script_list"]);
      expect(host.kernel.root.tools.has("automation_script_create")).toBe(false);
      const made = await call("automation_script_create", source);
      expect(made.kind).toBe("completed");
      if (made.kind !== "completed") throw new Error("catalogue fixture create failed");
      const created = JSON.parse(made.output) as { script_id: string; revision: number };
      const got = await call("automation_script_get", { script_id: created.script_id });
      if (got.kind !== "completed") throw new Error("catalogue fixture read failed");
      expect(JSON.parse(got.output).source).toBe(source.source);
      expect((await call("automation_script_create", source, "another_session")).kind).toBe("failed");
      const foreign = await host.createAutomationScript({ caller: ANN, sessionId: (await host.createSession({ caller: ANN })).session.id, ...source, manifest: { apiVersion: 1, language: "typescript" } });
      expect((await call("automation_script_get", { script_id: foreign.id })).kind).toBe("failed");
      const changed = await call("automation_script_update", { ...source, source: "// corrected\r\n", script_id: created.script_id, expected_revision: 1 });
      expect(changed.kind).toBe("completed");
      const stale = await call("automation_script_update", { ...source, script_id: created.script_id, expected_revision: 1 });
      expect(stale.kind === "failed" ? stale.error.code : "unexpected").toBe(AiErrorCode.VersionConflict);
      owner.close();
      expect((await call("automation_script_create", source)).kind).toBe("failed");
    } finally { owner.close(); await runtime.aclose(); }
  });
  const facts = (await bus.read([EventType.AutomationScriptChanged], head, 20)).events;
  expect(facts.filter(fact => fact.data.session_id === session.id)).toHaveLength(2);
  for (const fact of facts) expect(Object.keys(fact.data).sort()).toEqual(["owner_id", "revision", "script_id", "session_id", "state", "tenant"]);
});

test("product agent source binds registered catalogue tools to its actual running turn", async () => {
  let approvals = 0;
  const { host } = await startServer({ agent: { model: "fake:scripted", compaction: false, approver: async () => { approvals++; return true; }, settings: { budget: { maxSteps: 3, maxSeconds: 10 } } } }, { ownHost: false }, { cycle: false, replies: [{ tools: [{ name: "automation_script_create", input: source }] }, "catalogue fixture saved"] });
  await quietChat(host);
  const { session } = await host.createSession({ caller: ANN });
  await host.generate({ caller: ANN, sessionId: session.id, message: "Save the fixture source" });
  const scripts = await host.listAutomationScripts({ caller: ANN, sessionId: session.id });
  expect(scripts.items).toHaveLength(1);
  expect((await host.getAutomationScript({ caller: ANN, scriptId: scripts.items[0]!.id })).source).toBe(source.source);
  expect(approvals).toBe(1);
});

test.each(["failure", "cancel"] as const)("registered catalogue %s leaves no source or transactional fact", async ending => {
  const { host } = await startServer({}, { ownHost: false });
  const { session } = await host.createSession({ caller: ANN });
  const bus = await host.bus(); const head = await bus.head();
  await host.withEnv(async env => {
    const timeline = (await env.uow.timelines.get(session.activeTimelineId!))!;
    const turn = await seedTurn(env.uow, session, timeline, 1); await env.uow.commit();
    const owner = turnServices(env, new SessionJournal(env.uow, session, turn), session.id, turn.id); owner.activate();
    const stop = new AbortController();
    const runtime = await automationCatalogueTools(session, { ...owner.services, run: (scope, work) => owner.services.run(scope, async borrowed => { const result = await work(borrowed); if (ending === "failure") throw new Error("fixture rollback"); stop.abort(); return result; }) });
    try {
      const result = await runtime.invoke(AiToolInvocationSchema.parse({ callId: "fixture", tool: "automation_script_create", input: source, enabled: aiToolListEverything(), caller: ANN, conversationId: session.id.replaceAll("-", ""), signal: stop.signal }));
      expect(result.kind).toBe("failed");
    } finally { owner.close(); await runtime.aclose(); }
  });
  expect((await host.listAutomationScripts({ caller: ANN, sessionId: session.id })).items).toEqual([]);
  expect((await bus.read([EventType.AutomationScriptChanged], head, 20)).events).toEqual([]);
});
