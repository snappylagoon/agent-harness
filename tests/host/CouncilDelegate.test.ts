import { afterAll, expect, test } from "bun:test";

import "../../packages/host/src/PluginBindings";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { ASK_USER_QUESTION, BuiltinTool, FileReadOp, FileWriteOp, builtinTools } from "@agent-harness/agent";
import { AiCallerSchema, HarnessAvailability, HarnessId, parseAgentYaml } from "@agent-harness/core";
import type { IHost } from "@agent-harness/host";
import { harnessModels } from "@agent-harness/harnesses";
import { hostAgentRuntime } from "../../packages/host/src/AgentRuntimeBindings";
import { hostCouncil } from "../../packages/host/src/CouncilBindings";
import { hostSecrets } from "../../packages/host/src/SecretBindings";
import { invokeCouncilDelegate } from "@agent-harness/host/CouncilDelegate";
import { COUNCIL_SESSION_LABEL, MemberKind, type CouncilInvocation } from "@agent-harness/plugin-council";
import { answerApproval, listPendingApprovals } from "@agent-harness/sessions/services/SessionApprovals";
import { StaticAgentSource } from "@agent-harness/sessions/Agents";
import { SessionTurnState, newProject, newProjectRepo, newSessionProject, newSessionTypeSettings } from "@agent-harness/sessions/records";
import { SUBAGENT_SESSION_TYPE, ensureSubAgentSessionType } from "@agent-harness/sessions/services/SessionSubAgents";
import { freshEnv, seedTurn, until } from "../sessions/ServicesCSupport";
import { ScriptedGenerator, SlowModel, answer, delegateAgent, noteTool, toolCall } from "../sessions/SubAgentSupport";

const fixture = mkdtempSync(join(tmpdir(), "council-boundary-"));
const root = join(fixture, "workspace");
mkdirSync(root);
writeFileSync(join(root, "review.txt"), "inspectable council fixture");
afterAll(() => rmSync(fixture, { recursive: true, force: true }));

async function world(generator = new ScriptedGenerator(answer("reviewed")), externalHarness = false, fileTools = false) {
  const made = await freshEnv(generator);
  // A Council agent runs inside a turn of a Council session.
  Object.assign(made.session.labels, { [COUNCIL_SESSION_LABEL]: "true" });
  await made.uow.sessions.save(made.session);
  const turn = await seedTurn(made.uow, made.session, made.timeline, 1);
  await made.uow.commit();
  const saved: string[] = [];
  const parsed = parseAgentYaml("version: 1\nagent: reviewer\ndescription: Review\ninstructions: Inspect.\n");
  if (!parsed.ok) throw new Error("Invalid fixture agent");
  const env = {
    ...made.env,
    agents: new StaticAgentSource((_session, _config, commit) => {
      const agent = delegateAgent("reviewer", generator, {
        commit, tools: fileTools ? { local: [noteTool(saved)], files: builtinTools(root, { tools: [BuiltinTool.FileWrite, BuiltinTool.Bash] }) } : [noteTool(saved)],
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
    council: hostCouncil,
    agentRuntime: hostAgentRuntime,
    secrets: hostSecrets,
    sessionWorkspace: async () => ({ path: root, exists: true }),
    withEnv: async <T>(work: (env: typeof made.env) => Promise<T>) => await work(env),
    withReadEnv: async <T>(work: (env: typeof made.env) => Promise<T>) => await work(env),
  } as unknown as IHost;
  const input: CouncilInvocation = {
    runId: "council-test", origin: { sessionId: made.session.id, timelineId: made.timeline.id, turnId: turn.id, caller: AiCallerSchema.parse({ id: made.session.ownerId }) },
    member: { kind: MemberKind.Agent, agentId: "reviewer" }, readOnly: true, instructions: "", prompt: "Review", signal: new AbortController().signal,
  };
  return { ...made, host, input, saved, turn };
}

test("Council replaces catalog and nested tools with confined file reads and returns the child", async () => {
  const model = new ScriptedGenerator(toolCall(BuiltinTool.FileRead, { input: { op: FileReadOp.Read, path: "review.txt" } }), answer("reviewed"));
  const { host, input, uow, session, turn } = await world(model);
  const reply = await invokeCouncilDelegate(host, input);
  expect(reply).toMatchObject({ text: "reviewed", childSessionId: expect.any(String) });
  expect(model.requests[0]!.tools?.flatMap((tool) => "function" in tool ? [tool.function.name] : []).sort()).toEqual([BuiltinTool.FileRead, BuiltinTool.Glob, BuiltinTool.Grep].sort());
  expect(JSON.stringify(model.requests[1])).toContain("inspectable council fixture");
  expect((await uow.sessions.childrenOf(session.id, { parentTurnId: turn.id })).map((child) => child.id)).toEqual([reply.childSessionId!]);
});

test.each([["the default budget", null], ["a configured sub-agent limit", 4]] as const)(
  "Council children inherit %s",
  async (_name, maxSteps) => {
    const reads = Array.from({ length: 25 }, (_, index) =>
      toolCall(BuiltinTool.FileRead, { id: `read-${index}`, input: { op: FileReadOp.Read, path: "review.txt" } }));
    const model = new ScriptedGenerator(...reads, answer("reviewed all files"));
    const { host, input, uow, session, turn } = await world(model);
    if (maxSteps !== null) {
      await ensureSubAgentSessionType(uow);
      await uow.sessionTypes.addSettings(newSessionTypeSettings({
        sessionType: SUBAGENT_SESSION_TYPE, version: 1, config: { agent: { budget: { maxSteps } } },
      }));
      await expect(invokeCouncilDelegate(host, input)).rejects.toThrow("ended with exhausted");
      const [child] = await uow.sessions.childrenOf(session.id, { parentTurnId: turn.id });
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
  const { host, input, uow, session, turn } = await world();
  const controller = new AbortController();
  if (kind === "canceled") controller.abort();
  const origin = { ...input.origin, ...(kind === "caller" ? { caller: AiCallerSchema.parse({ id: "someone-else" }) } : {}), ...(kind === "timeline" ? { timelineId: "stale-timeline" } : {}) };
  if (kind === "tenant") Object.defineProperty(host, "tenant", { value: "other-tenant" });
  await expect(invokeCouncilDelegate(host, { ...input, origin, signal: controller.signal })).rejects.toThrow();
  expect(await uow.sessions.childrenOf(session.id, { parentTurnId: turn.id })).toEqual([]);
});

test("Council cancellation stops an executing child", async () => {
  const model = new SlowModel(100, answer("late"));
  const { host, input, uow, session, turn } = await world(model);
  const controller = new AbortController();
  const running = invokeCouncilDelegate(host, { ...input, signal: controller.signal });
  const settled = running.then(() => false, () => true);
  await model.started;
  controller.abort();
  expect(await settled).toBe(true);
  const [child] = await uow.sessions.childrenOf(session.id, { parentTurnId: turn.id });
  expect(child).toBeDefined();
  expect((await uow.turns.onTimelines([child!.activeTimelineId!])).get(child!.activeTimelineId!)?.at(-1)?.state).toBe(SessionTurnState.Canceled);
});

const names = (model: ScriptedGenerator) => (model.requests[0]!.tools ?? []).flatMap((tool) => "function" in tool ? [tool.function.name] : []);

test.each([
  ["a read only agent", MemberKind.Agent, true],
  ["a writable agent", MemberKind.Agent, false],
  ["a writable model", MemberKind.Model, false],
] as const)("Council offers %s the matching tools", async (_name, kind, readOnly) => {
  const model = new ScriptedGenerator(answer("done"));
  const { host, input } = await world(model, false, true);
  const member = kind === MemberKind.Agent ? input.member : { kind: MemberKind.Model, model: "" } as const;
  await invokeCouncilDelegate(host, { ...input, member, readOnly });
  const offered = names(model);
  expect(offered.some((name) => name.endsWith(BuiltinTool.FileWrite))).toBe(!readOnly);
  expect(offered.some((name) => name.endsWith(BuiltinTool.Bash))).toBe(!readOnly);
  expect(offered.includes(BuiltinTool.FileRead)).toBe(readOnly);
});

async function approveWhileRunning(made: Awaited<ReturnType<typeof world>>, running: Promise<unknown>): Promise<void> {
  let done = false;
  void running.finally(() => { done = true; }).catch(() => undefined);
  const { env, input, session } = made;
  while (!done) {
    const [ask] = await listPendingApprovals(env, { caller: input.origin.caller, sessionId: session.id });
    if (ask !== undefined) {
      await answerApproval(env, { caller: input.origin.caller, sessionId: session.id, askId: ask.askId, approved: true });
    }
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}

test("a writable Council member changes a file in its workspace", async () => {
  const target = join(root, "written.txt");
  const model = new ScriptedGenerator(toolCall(`files___${BuiltinTool.FileWrite}`, { input: { op: FileWriteOp.Write, path: "written.txt", content: "member wrote this" } }), answer("written"));
  const made = await world(model, false, true);
  const running = invokeCouncilDelegate(made.host, { ...made.input, readOnly: false });
  await approveWhileRunning(made, running);
  expect((await running).text).toBe("written");
  expect(readFileSync(target, "utf8")).toBe("member wrote this");
});

test("a writable Council member waits on the Council session for an answer to its write", async () => {
  const model = new ScriptedGenerator(toolCall("save_note", { input: { text: "pending" } }), answer("saved"));
  const made = await world(model);
  const running = invokeCouncilDelegate(made.host, { ...made.input, readOnly: false });
  await until(async () => (await listPendingApprovals(made.env, { caller: made.input.origin.caller, sessionId: made.session.id })).length === 1);
  expect(made.saved).toEqual([]);
  await approveWhileRunning(made, running);
  await running;
  expect(made.saved).toEqual(["pending"]);
});

test("a read only Council member cannot write a file", async () => {
  const target = join(root, "refused.txt");
  const model = new ScriptedGenerator(toolCall(BuiltinTool.FileWrite, { input: { op: FileWriteOp.Write, path: "refused.txt", content: "no" } }), answer("done"));
  const { host, input } = await world(model, false, true);
  await invokeCouncilDelegate(host, { ...input, readOnly: true });
  expect(() => readFileSync(target, "utf8")).toThrow();
});

test("Council rejects an origin that is not a Council session", async () => {
  const { host, input, session, uow } = await world();
  delete session.labels[COUNCIL_SESSION_LABEL];
  await uow.sessions.save(session);
  await expect(invokeCouncilDelegate(host, input)).rejects.toThrow("active Council turn");
});

test.each([
  { model: "native", reasoning: "low", refusal: "does not advertise 'low'" },
  { model: "without-efforts", reasoning: "high", refusal: "does not advertise 'high'" },
  { model: "unknown-native", reasoning: "high", refusal: "is not listed by 'codex'" },
] as const)("Council refuses native $model / $reasoning before creating a child", async ({ model, reasoning, refusal }) => {
  const generator = new ScriptedGenerator(answer("must not run"));
  const { host, input, uow, session, turn } = await world(generator);
  Object.assign(host.kernel.root, { harnessRouter: { route: (id: string) => ({ id }) } });
  const requested: unknown[] = [];
  host.harnessesModels = async (request) => {
    requested.push(request);
    return { harnesses: [harnessModels(HarnessId.Codex, { kind: HarnessAvailability.Ready, probeId: 1, version: "fixture" }, [
      { id: "native", name: "Native", reasoning: { supportedEfforts: ["high"] } },
      { id: "without-efforts", name: "No advertised efforts" },
    ])] };
  };
  await expect(invokeCouncilDelegate(host, {
    ...input, member: { kind: MemberKind.Agent, agentId: "reviewer", harness: HarnessId.Codex, model, reasoning },
  })).rejects.toThrow(refusal);
  expect(requested).toEqual([{ caller: input.origin.caller, harnessId: HarnessId.Codex, refresh: true }]);
  expect(generator.calls).toBe(0);
  expect(await uow.sessions.childrenOf(session.id, { parentTurnId: turn.id })).toEqual([]);
});
