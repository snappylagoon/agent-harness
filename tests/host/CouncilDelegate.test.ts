import { afterAll, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { ASK_USER_QUESTION, BuiltinTool, FileReadOp } from "@agent-harness/agent";
import { AiCallerSchema, parseAgentYaml } from "@agent-harness/core";
import type { IHost } from "@agent-harness/host";
import { invokeCouncilDelegate } from "@agent-harness/host/CouncilDelegate";
import { MemberKind, type CouncilInvocation } from "@agent-harness/plugin-council";
import { StaticAgentSource } from "@agent-harness/sessions/Agents";
import { SessionTurnState, newProject, newProjectRepo, newSessionProject, newSessionTypeSettings } from "@agent-harness/sessions/records";
import { SUBAGENT_SESSION_TYPE, ensureSubAgentSessionType } from "@agent-harness/sessions/services/SessionSubAgents";
import { freshEnv } from "../sessions/ServicesCSupport";
import { ScriptedGenerator, SlowModel, answer, delegateAgent, noteTool, toolCall } from "../sessions/SubAgentSupport";

const fixture = mkdtempSync(join(tmpdir(), "council-boundary-"));
const root = join(fixture, "workspace");
mkdirSync(root);
writeFileSync(join(root, "review.txt"), "inspectable council fixture");
afterAll(() => rmSync(fixture, { recursive: true, force: true }));

async function world(generator = new ScriptedGenerator(answer("reviewed")), externalHarness = false) {
  const made = await freshEnv(generator);
  const saved: string[] = [];
  const parsed = parseAgentYaml("version: 1\nagent: reviewer\ndescription: Review\ninstructions: Inspect.\n");
  if (!parsed.ok) throw new Error("Invalid fixture agent");
  const env = {
    ...made.env,
    agents: new StaticAgentSource((_session, _config, commit) => {
      const agent = delegateAgent("reviewer", generator, {
        commit, tools: [noteTool(saved)],
        delegates: [{ name: "nested", description: "A nested delegate", agent: delegateAgent("nested", new ScriptedGenerator(answer("nested"))) }],
      });
      return externalHarness ? agent.withHarness({ name: "external" } as never) : agent;
    }),
    agentCatalog: { get: () => ({ definition: parsed.definition, revision: parsed.revision, missing: () => ({ skills: [], tools: [], mcp: [] }) }) },
    delegateLifecycle: {
      prepare: async () => { throw new Error("Member must not enter delegate delivery lifecycle"); },
      resultNotes: async () => { throw new Error("Member must not deliver independently"); },
    },
  };
  const host = {
    tenant: made.session.tenant,
    kernel: { root: { tools: { ids: () => [] } } },
    sessionWorkspace: async () => ({ path: root, exists: true }),
    withEnv: async <T>(work: (env: typeof made.env) => Promise<T>) => await work(env),
    withReadEnv: async <T>(work: (env: typeof made.env) => Promise<T>) => await work(env),
  } as unknown as IHost;
  const input: CouncilInvocation = {
    runId: "council-test", origin: { sessionId: made.session.id, timelineId: made.timeline.id, turnId: null, caller: AiCallerSchema.parse({ id: made.session.ownerId }) },
    member: { kind: MemberKind.Agent, agentId: "reviewer" }, instructions: "", prompt: "Review", signal: new AbortController().signal,
  };
  return { ...made, host, input, saved };
}

test("Council replaces catalog and nested tools with confined file reads and returns the child", async () => {
  const model = new ScriptedGenerator(toolCall(BuiltinTool.FileRead, { input: { op: FileReadOp.Read, path: "review.txt" } }), answer("reviewed"));
  const { host, input, uow, session } = await world(model);
  const reply = await invokeCouncilDelegate(host, input);
  expect(reply).toMatchObject({ text: "reviewed", childSessionId: expect.any(String) });
  expect(model.requests[0]!.tools?.flatMap((tool) => "function" in tool ? [tool.function.name] : []).sort()).toEqual([BuiltinTool.FileRead, BuiltinTool.Glob, BuiltinTool.Grep].sort());
  expect(JSON.stringify(model.requests[1])).toContain("inspectable council fixture");
  expect((await uow.sessions.childrenOf(session.id, { parentTurnId: null })).map((child) => child.id)).toEqual([reply.childSessionId!]);
});

test.each([["the default budget", null], ["a configured sub-agent limit", 4]] as const)(
  "Council children inherit %s",
  async (_name, maxSteps) => {
    const reads = Array.from({ length: 25 }, (_, index) =>
      toolCall(BuiltinTool.FileRead, { id: `read-${index}`, input: { op: FileReadOp.Read, path: "review.txt" } }));
    const model = new ScriptedGenerator(...reads, answer("reviewed all files"));
    const { host, input, uow, session } = await world(model);
    if (maxSteps !== null) {
      await ensureSubAgentSessionType(uow);
      await uow.sessionTypes.addSettings(newSessionTypeSettings({
        sessionType: SUBAGENT_SESSION_TYPE, version: 1, config: { agent: { budget: { maxSteps } } },
      }));
      await expect(invokeCouncilDelegate(host, input)).rejects.toThrow("ended with exhausted");
      const [child] = await uow.sessions.childrenOf(session.id, { parentTurnId: null });
      expect((await uow.turns.onTimeline(child!.activeTimelineId!)).at(-1)?.state).toBe(SessionTurnState.Exhausted);
    } else {
      expect((await invokeCouncilDelegate(host, input)).text).toBe("reviewed all files");
      expect(model.calls).toBe(26);
    }
  },
  20_000,
);

test("a Council agent receives the reply to its question in the same child turn", async () => {
  const model = new ScriptedGenerator(toolCall(ASK_USER_QUESTION, {
    input: { title: "Deployment", questions: [{ id: "env", title: "Which environment?" }] },
  }), answer("reviewed"));
  const { host, input } = await world(model);
  const questions: string[] = [];
  const reply = await invokeCouncilDelegate(host, { ...input, ask: async (form, address) => {
    questions.push(form.questions[0]!.title);
    expect(address).toBe("test:m");
    return "Use staging";
  } });
  expect(questions).toEqual(["Which environment?"]);
  expect(JSON.stringify(model.requests[1])).toContain("Use staging");
  expect(reply.text).toBe("reviewed");
});

test.each([true, false])("Council reads an external repository only when linked (%s)", async (linked) => {
  const repo = join(fixture, "repository");
  mkdirSync(repo, { recursive: true });
  const path = join(repo, "repo.txt");
  writeFileSync(path, "registered repo contents");
  const model = new ScriptedGenerator(toolCall(BuiltinTool.FileRead, { input: { op: FileReadOp.Read, path } }), answer("done"));
  const { host, input, session, uow } = await world(model);
  const project = newProject({ tenant: session.tenant, ownerId: session.ownerId, name: "Fixture", slug: "fixture", rootPath: root });
  await uow.projects.create(project);
  if (linked) await uow.projects.addRepo(newProjectRepo({ projectId: project.id, name: "repository", path: repo }));
  await uow.sessionProjects.bind(newSessionProject({ projectId: project.id, sessionId: session.id }));
  await uow.commit();
  await invokeCouncilDelegate(host, input);
  expect(JSON.stringify(model.requests[1])).toContain(linked ? "registered repo contents" : "outside_root");
});

test.each([BuiltinTool.Bash, BuiltinTool.FileWrite, BuiltinTool.HttpGet, "save_note", "nested"])("Council refuses an unoffered %s call", async (name) => {
  const model = new ScriptedGenerator(toolCall(name, { input: { text: "write", command: "write", path: "review.txt", content: "write" } }), answer("done"));
  const { host, input, saved } = await world(model);
  await invokeCouncilDelegate(host, input).catch(() => undefined);
  expect(saved).toEqual([]);
  expect(model.requests[0]!.tools?.some((tool) => "function" in tool && tool.function.name === name)).toBe(false);
});

test("Council file reads cannot leave the authorized workspace", async () => {
  const model = new ScriptedGenerator(toolCall(BuiltinTool.FileRead, { input: { op: FileReadOp.Read, path: "../outside.txt" } }), answer("done"));
  const { host, input } = await world(model);
  await invokeCouncilDelegate(host, input).catch(() => undefined);
  expect(JSON.stringify(model.requests[1])).toContain("outside_root");
});

test("Council rejects an external harness before the model runs", async () => {
  const model = new ScriptedGenerator(answer("must not run"));
  const { host, input } = await world(model, true);
  await expect(invokeCouncilDelegate(host, input)).rejects.toThrow("internal tool boundary");
  expect(model.calls).toBe(0);
});

test.each(["caller", "tenant", "timeline", "canceled"])("Council rejects invalid %s authority before creating a child", async (kind) => {
  const { host, input, uow, session } = await world();
  const controller = new AbortController();
  if (kind === "canceled") controller.abort();
  const origin = { ...input.origin, ...(kind === "caller" ? { caller: AiCallerSchema.parse({ id: "someone-else" }) } : {}), ...(kind === "timeline" ? { timelineId: "stale-timeline" } : {}) };
  if (kind === "tenant") Object.defineProperty(host, "tenant", { value: "other-tenant" });
  await expect(invokeCouncilDelegate(host, { ...input, origin, signal: controller.signal })).rejects.toThrow();
  expect(await uow.sessions.childrenOf(session.id, { parentTurnId: null })).toEqual([]);
});

test("Council cancellation stops an executing child", async () => {
  const model = new SlowModel(100, answer("late"));
  const { host, input, uow, session } = await world(model);
  const controller = new AbortController();
  const running = invokeCouncilDelegate(host, { ...input, signal: controller.signal });
  const settled = running.then(() => false, () => true);
  await model.started;
  controller.abort();
  expect(await settled).toBe(true);
  const [child] = await uow.sessions.childrenOf(session.id, { parentTurnId: null });
  expect(child).toBeDefined();
  expect((await uow.turns.onTimelines([child!.activeTimelineId!])).get(child!.activeTimelineId!)?.at(-1)?.state).toBe(SessionTurnState.Canceled);
});
