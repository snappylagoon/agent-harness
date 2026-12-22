// G66 (offline): a held Council run leaves the session free, then delivers its answer.
import { expect, spyOn, test } from "bun:test";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { AiSignalHarness, AiTurnOutcome, BuiltinTool, WorkspaceAccess, aiHarnessEnd, aiModelFinished, type AiAgentContext } from "@agent-harness/agent";
import { AiCallerSchema, AiResolvedTextSettingsSchema, AiRole, AiStopReason, AiTurnSchema, ContextReferenceKind, DEFAULT_PROJECT_AGENT, HARNESS_NAME, HarnessId, ISSUE_READ, ISSUE_REVIEW, ISSUE_WRITE, OPERATIONS, aiMessageFromText, aiMessageText, newId, parseAgentYaml } from "@agent-harness/core";
import { createHost } from "@agent-harness/host";
import { invokeCouncilDelegate } from "@agent-harness/host/CouncilDelegate";
import { SKILLS_TOOL } from "@agent-harness/agent/SkillsTool";
import { TASK_BOARD_SKILL_ID } from "@agent-harness/plugin-task-board";
import { COUNCIL_CONFIGURE_COMMAND, COUNCIL_ID, COUNCIL_SESSION_LABEL, COUNCIL_SESSION_TYPE, builtInPreset, CouncilCollection, CouncilQuestionStatus, MemberKind, MemberStatus, RunEventKind, RunPhase, stepRun, type CouncilRun, type RunEvent, type RunState } from "@agent-harness/plugin-council";
import { SessionTurnState, sessionTurnStateTerminal } from "@agent-harness/sessions";
import { OperationRunStatus } from "@agent-harness/core/operations/Run";
import { AiQuestionAskSchema } from "@agent-harness/core/ask/index";

import { goldenLabel } from "../support/Titles";

async function until<T>(read: () => Promise<T | undefined>): Promise<T> {
  const deadline = Date.now() + 10_000;
  while (Date.now() < deadline) {
    const result = await read();
    if (result !== undefined) return result;
    await Bun.sleep(25);
  }
  throw new Error("STALE: Council answer did not arrive");
}

const caller = AiCallerSchema.parse({ id: "council-tester" });

function registerCouncilAgents(host: Awaited<ReturnType<typeof openCouncilHost>>, ids: readonly string[]) {
  const root = host.kernel.root;
  for (const id of ids) {
    const parsed = parseAgentYaml(`version: 1\nagent: ${id}\ndescription: Council test agent\ninstructions: Inspect.\nmodel: fake:scripted\n`);
    if (!parsed.ok) throw new Error("Invalid Council agent fixture");
    root.agents.register(id, { definition: parsed.definition, revision: parsed.revision, origin: "user", canEdit: true, path: `${id}.agent.yaml`, requires: { skills: [], mcp: [], tools: [] } }, root);
  }
}

const openCouncilHost = (withBundledAgent = false, board?: { projects: string; replies: readonly unknown[] }) => createHost({
    plugins: [
      { id: "storage", module: "@agent-harness/plugin-storage/Storage", options: { url: "libsql::memory:" } },
      { id: "data", module: "@agent-harness/plugin-data/Data", options: { apiAllow: ["council/runs", "council/board-presets", "council/presets"] } },
      { id: "fake", module: "@agent-harness/plugin-providers/Fake", options: { replies: board?.replies ?? [{ text: "The test answer.", usage: { input: 108, output: 27 } }] } },
      { id: "own", module: "@agent-harness/plugin-harnesses/AgentHarness" },
      { id: "router", module: "@agent-harness/plugin-harnesses/Router" },
      { id: "council", module: "@agent-harness/plugin-council/Council" },
      ...(board === undefined ? [] : [{ id: "task-board", module: "@agent-harness/plugin-task-board/TaskBoard" }]),
      ...(withBundledAgent ? [
        { id: "skills-internal", module: "@agent-harness/plugin-skills/Internal" },
        { id: "agents-directory", module: "@agent-harness/plugin-agents/Directory", options: { shipped: true } },
      ] : []),
    ],
    agent: { model: "fake:scripted" },
    ...(board === undefined ? {} : { projects: board.projects }),
    embedding: "none",
    loops: { embedding: false, files: false, recovery: false, turns: false },
});

test("a Council Assistant delegate discovers and loads the Task Board skill and reads its own project", async () => {
  const projects = mkdtempSync(join(tmpdir(), "council-board-"));
  const host = await openCouncilHost(true, { projects, replies: [
    { tools: [{ name: SKILLS_TOOL, input: { op: "list", query: "task board" } }] },
    { tools: [{ name: SKILLS_TOOL, input: { op: "load", skill_name: TASK_BOARD_SKILL_ID } }] },
    { tools: [{ name: ISSUE_READ, input: { op: "list" } }] },
    "Reviewed project tasks.",
  ] });
  try {
    const { project } = await host.createProject({ caller, name: "Council board" });
    const { project: other } = await host.createProject({ caller, name: "Separate board" });
    const { session } = await host.createSession({ caller, project: project.id });
    await host.createIssue({ caller, projectId: project.id, title: "Verify project release" });
    await host.createIssue({ caller, projectId: other.id, title: "Separate board task" });
    const reply = await invokeCouncilDelegate(host, {
      runId: newId(), origin: { caller, sessionId: session.id, timelineId: session.activeTimelineId!, turnId: null },
      member: { kind: MemberKind.Agent, agentId: DEFAULT_PROJECT_AGENT, tools: [] }, readOnly: true, instructions: "", prompt: "Review project tasks.",
      signal: AbortSignal.timeout(10_000),
    });
    const child = await host.getTranscript({ caller, sessionId: reply.childSessionId! });
    const output = child.items.flatMap(({ messages }) => messages.flatMap(({ message }) =>
      message.content.flatMap((part) => part.kind === "tool_result" ? [part.output] : [])));
    expect(output[0]).toContain(TASK_BOARD_SKILL_ID);
    expect(output[1]).toContain(`Tools of this skill (available): ${ISSUE_READ}`);
    expect(output[1]).toContain(`${ISSUE_WRITE} (missing)`);
    expect(output[1]).toContain(`${ISSUE_REVIEW} (missing)`);
    expect(output[2]).toContain("Verify project release");
    expect(output[2]).not.toContain("Separate board task");
  } finally {
    await host.dispose();
    rmSync(projects, { recursive: true, force: true });
  }
}, 20_000);

test("Council board presets can be saved before a session and are private to the caller", async () => {
  const host = await openCouncilHost();
  try {
    const scope = { plugin: COUNCIL_ID, collection: CouncilCollection.BoardPresets, scopeKind: "user" } as const;
    const data = { name: "Review setup", roster: {
      members: [{ kind: MemberKind.Model, model: "fake:scripted", reasoning: "medium", skills: ["review"] }],
      chair: { kind: MemberKind.Agent, agentId: "reviewer", reasoning: "high" },
    } };
    const record = await host.pluginDataCreate({ ...scope, caller, data });
    expect((await host.pluginDataList({ ...scope, caller })).rows).toMatchObject([{ id: record.id, data }]);
    const other = AiCallerSchema.parse({ id: "other-council-tester" });
    expect((await host.pluginDataList({ ...scope, caller: other })).rows).toEqual([]);
  } finally {
    await host.dispose();
  }
}, 20_000);

test.each(["code-plan", "code-review"])("the %s preset uses Assistant for distinct Council roles", (id) => {
  const members = builtInPreset(id, "fake:scripted")!.members;
  expect(members).toEqual(members.map(({ role }) => ({
    kind: MemberKind.Agent, agentId: DEFAULT_PROJECT_AGENT, role, personality: expect.any(String),
  })));
  expect(new Set(members.map(({ role }) => role)).size).toBe(members.length);
});

test(goldenLabel("G66"), async () => {
  const gate = Promise.withResolvers<void>();
  const host = await openCouncilHost();
  try {
    const original = host.councilPort;
    const invoked = Promise.withResolvers<void>();
    const prompts: string[] = [];
    Object.defineProperty(host, "councilPort", { value: {
      ...original,
      invoke: async (input: Parameters<typeof original.invoke>[0]) => {
        prompts.push(input.prompt);
        const reply = await original.invoke(input);
        invoked.resolve();
        await gate.promise;
        return reply;
      },
    } });
    const { session } = await host.createSession({ caller, labels: { model: "fake:scripted" } });
    const scope = { caller, sessionId: session.id };
    await host.startTurn({ ...scope, message: "Private conversation marker" });
    await until(async () => {
      const transcript = await host.getTranscript(scope);
      return transcript.items.some((item) => sessionTurnStateTerminal(item.turn.state)
        && item.messages.some(({ message }) => aiMessageText(message) === "Private conversation marker")) ? true : undefined;
    });
    const argumentsForRun = { focus: "Check the tradeoffs", context: "Selected design notes", members: 2, request_id: newId() };
    expect(await host.runCommand({ ...scope, command: "council" })).toMatchObject({ kind: "action", ok: false });
    await expect(host.runCommand({ ...scope, command: "council:run", arguments: argumentsForRun })).rejects.toThrow();
    expect(prompts).toEqual([]);
    const result = await host.runCommand({ ...scope, command: "council:run", arguments: argumentsForRun, confirmed: true });
    expect(result).toMatchObject({ kind: "action", ok: true, message: "Council running" });
    expect(await host.runCommand({ ...scope, command: "council:run", arguments: argumentsForRun, confirmed: true })).toEqual(result);
    await Promise.race([invoked.promise, Bun.sleep(3000).then(() => { throw new Error("STALE: Council did not start"); })]);
    const liveRun = await until(async () => {
      const row = await host.pluginDataGet({ ...scope, plugin: COUNCIL_ID, collection: CouncilCollection.Runs, scopeKind: "session", scopeId: session.id, id: argumentsForRun.request_id });
      const run = row.data as unknown as CouncilRun;
      return Object.keys(run.memberSessions ?? {}).length === 2 ? run : undefined;
    });
    expect(liveRun.state.phase).toBe(RunPhase.Deliberating);
    const chat = await host.startTurn({ ...scope, message: "We can continue chatting." });
    expect(chat.turn).not.toBeNull();

    gate.resolve();
    const answered = await until(async () => {
      const transcript = await host.getTranscript(scope);
      const messages = transcript.items.flatMap((item) => item.messages.map(({ message }) => aiMessageText(message)));
      return messages.some((text) => text.includes("</council_result>")) ? messages : undefined;
    });
    expect(answered.filter((text) => text.includes("</council_result>"))).toEqual([
      expect.stringMatching(/<council_result job="[^"]+">\s*Check the tradeoffs\s*The test answer\./),
    ]);
    expect(prompts.map((prompt) => JSON.parse(prompt))).toEqual(Array.from({ length: 2 }, () => expect.objectContaining({
      question: "Check the tradeoffs", context: "Selected design notes",
    })));
    expect(prompts.join("\n")).not.toContain("Private conversation marker");
  } finally {
    gate.resolve();
    await host.dispose();
  }
}, 20_000);

test("Council can deliver the first entry in a new chat", async () => {
  const host = await openCouncilHost();
  try {
    const { session } = await host.createSession({ caller, labels: { model: "fake:scripted" } });
    const scope = { caller, sessionId: session.id };
    const result = await host.runCommand({ ...scope, command: "council:run", confirmed: true, arguments: { focus: "Check the deployment", members: 1 } });
    expect(result).toMatchObject({ ok: true });
    const first = await until(async () => (await host.getTranscript(scope)).items[0]);
    expect(first.messages.map(({ message }) => aiMessageText(message)).join("\n")).toContain("</council_result>");
  } finally {
    await host.dispose();
  }
}, 20_000);

test.each([DEFAULT_PROJECT_AGENT, "agha"])("the bundled Assistant can chair and serve on the same Council using %s", async (agentId) => {
  const host = await openCouncilHost(true);
  try {
    expect(host.listAgents().items.map(({ id, name }) => ({ id, name }))).toEqual([{ id: DEFAULT_PROJECT_AGENT, name: "Assistant" }]);
    const { session } = await host.createSession({ caller, labels: { [COUNCIL_SESSION_LABEL]: "true" } });
    const scope = { caller, sessionId: session.id };
    const agent = { kind: MemberKind.Agent, agentId };
    expect(await host.runCommand({
      ...scope, command: COUNCIL_CONFIGURE_COMMAND, confirmed: true, arguments: { roster: JSON.stringify({ members: [{ ...agent, personality: "analyst" }, { ...agent, personality: "skeptic" }], chair: agent }) },
    })).toMatchObject({ ok: true });
    const { turn } = await host.startTurn({ ...scope, message: "Check the proposed plan." });
    const run = await until(async () => {
      const { rows } = await host.pluginDataList({ ...scope, plugin: COUNCIL_ID, collection: CouncilCollection.Runs, scopeKind: "session", scopeId: session.id });
      const row = rows[0]?.data as unknown as CouncilRun | undefined;
      return row?.state.phase === RunPhase.Completed ? row : undefined;
    });
    expect(run.preset.members.map((member) => member.personalitySnapshot?.id)).toEqual(["analyst", "skeptic"]);
    const childId = run.memberSessions?.[0];
    expect(childId).toBeDefined();
    const child = await host.getSession({ caller, sessionId: childId! });
    expect(child.session).toMatchObject({ parentSessionId: session.id, parentTurnId: turn?.id, agentRef: DEFAULT_PROJECT_AGENT });
  } finally {
    await host.dispose();
  }
}, 20_000);

test("a Council session runs its saved agents on the first question and each follow-up", async () => {
  const host = await openCouncilHost();
  const workspace = mkdtempSync(join(tmpdir(), "council-session-"));
  writeFileSync(join(workspace, "design.txt"), "An explicitly selected design note.");
  const workspaceOf = spyOn(host, "sessionWorkspace").mockResolvedValue({ path: workspace, exists: true });
  try {
    const port = host.councilPort;
    registerCouncilAgents(host, ["reviewer", "chair"]);
    const invoke = spyOn(port, "invoke").mockResolvedValue({ text: "Member notes." });
    Object.defineProperty(host, "councilPort", { value: port });
    const { session } = await host.createSession({ caller, labels: { [COUNCIL_SESSION_LABEL]: "true" } });
    expect(session.sessionType).toBe("chat");
    const scope = { caller, sessionId: session.id };
    const agent = (agentId: string) => ({ kind: MemberKind.Agent, agentId, harness: HARNESS_NAME }) as const;
    const configure = async (roster: unknown) => await host.runCommand({
      ...scope, command: COUNCIL_CONFIGURE_COMMAND, confirmed: true, arguments: { roster: JSON.stringify(roster) },
    });
    expect(await configure({ members: [{ kind: MemberKind.Model, model: "fake:scripted" }], chair: agent("chair") })).toMatchObject({ ok: false });
    expect(await configure({ members: [agent("reviewer")], chair: agent("chair") })).toMatchObject({ ok: true });

    for (const [index, message] of ["Choose an approach", "Why choose it?"].entries()) {
      await host.startTurn({ ...scope, message, ...(index === 0 ? { references: [{ kind: ContextReferenceKind.File, id: "design.txt" }] } : {}) });
      const item = await until(async () => (await host.getTranscript(scope)).items.find((turn) =>
        sessionTurnStateTerminal(turn.turn.state) && turn.turn.depth === index + 1));
      expect(item.messages.filter(({ message: one }) => one.role === AiRole.USER).map(({ message: one }) => aiMessageText(one))).toEqual([message]);
      expect(item.messages.filter(({ message: one }) => one.role === AiRole.ASSISTANT).map(({ message: one }) => aiMessageText(one))).toEqual([
        "The test answer.",
      ]);
      const invocations = invoke.mock.calls.slice(index, index + 1).map(([input]) => input);
      expect(invocations.map(({ member }) => member)).toEqual([{ ...agent("reviewer"), personalitySnapshot: null }]);
      expect(invocations[0]?.prompt).toContain(message);
      expect((await host.getSession(scope)).session.title).toBe("Choose an approach");
      if (index === 0) {
        expect(invocations[0]?.prompt).toContain("An explicitly selected design note.");
      } else {
        expect(invocations[0]?.prompt).toContain("The test answer.");
      }
    }
    expect((await host.getTranscript(scope)).items).toHaveLength(2);
  } finally {
    workspaceOf.mockRestore();
    await host.dispose();
    rmSync(workspace, { recursive: true, force: true });
  }
}, 20_000);

test("regenerating a Council answer runs the roster saved after the first answer", async () => {
  const host = await openCouncilHost();
  try {
    const port = host.councilPort;
    registerCouncilAgents(host, ["reviewer", "auditor", "chair"]);
    const invoke = spyOn(port, "invoke").mockResolvedValue({ text: "Member notes." });
    Object.defineProperty(host, "councilPort", { value: port });
    const { session } = await host.createSession({ caller, labels: { [COUNCIL_SESSION_LABEL]: "true" } });
    const scope = { caller, sessionId: session.id };
    const agent = (agentId: string) => ({ kind: MemberKind.Agent, agentId, harness: HARNESS_NAME }) as const;
    const configure = async (member: string) => await host.runCommand({
      ...scope, command: COUNCIL_CONFIGURE_COMMAND, confirmed: true, arguments: { roster: JSON.stringify({ members: [agent(member)], chair: agent("chair") }) },
    });
    expect(await configure("reviewer")).toMatchObject({ ok: true });
    await host.startTurn({ ...scope, message: "Choose an approach" });
    const first = await until(async () => (await host.getTranscript(scope)).items.find((turn) => sessionTurnStateTerminal(turn.turn.state)));

    expect(await configure("auditor")).toMatchObject({ ok: true });
    await host.startRegenerate({ ...scope, turnId: first.turn.id });
    await until(async () => invoke.mock.calls.length > 1 ? true : undefined);

    expect(invoke.mock.calls.map(([input]) => input.member)).toEqual([
      { ...agent("reviewer"), personalitySnapshot: null }, { ...agent("auditor"), personalitySnapshot: null },
    ]);
  } finally {
    await host.dispose();
  }
}, 20_000);

test.each([true, false])("a Council saves its input before a failed run with automatic naming set to %s", async (enabled) => {
  const host = await openCouncilHost();
  const release = Promise.withResolvers<void>();
  const input = "Compare the proposed designs";
  try {
    registerCouncilAgents(host, ["reviewer", "chair"]);
    const port = host.councilPort;
    spyOn(port, "invoke").mockImplementation(async () => {
      await release.promise;
      throw new Error("Member unavailable");
    });
    Object.defineProperty(host, "councilPort", { value: port });
    const { session } = await host.createSession({ caller, labels: { [COUNCIL_SESSION_LABEL]: "true" } });
    const scope = { caller, sessionId: session.id };
    await host.updateSessionSettings({ ...scope, config: { operations: { title: { enabled } } } });
    const agent = (agentId: string) => ({ kind: MemberKind.Agent, agentId, harness: HARNESS_NAME });
    expect(await host.runCommand({
      ...scope, command: COUNCIL_CONFIGURE_COMMAND, confirmed: true,
      arguments: { roster: JSON.stringify({ members: [agent("reviewer")], chair: agent("chair") }) },
    })).toMatchObject({ ok: true });

    await host.startTurn({ ...scope, message: input });
    const started = await until(async () => {
      const item = (await host.getTranscript(scope)).items[0];
      return item?.messages.length ? item : undefined;
    });
    expect(started.messages.map(({ message }) => aiMessageText(message))).toEqual([input]);
    if (enabled) {
      await until(async () => (await host.getSession(scope)).session.title === input ? true : undefined);
    }
    release.resolve();
    const ended = await until(async () => (await host.getTranscript(scope)).items.find(({ turn }) => sessionTurnStateTerminal(turn.state)));
    expect(ended.messages.filter(({ message }) => message.role === AiRole.USER).map(({ message }) => aiMessageText(message))).toEqual([input]);
    expect((await host.getSession(scope)).session.title).toBe(enabled ? input : null);
  } finally {
    release.resolve();
    await host.dispose();
  }
}, 20_000);

test.each(["conversation", "background"])("a %s Council runs the configured model and effort on each selected harness", async (mode) => {
  const host = await openCouncilHost();
  try {
    const root = host.kernel.root;
    registerCouncilAgents(host, ["reviewer", "chair"]);
    const heard: { model: string; reasoning: unknown; prompt: string }[] = [];
    class FixtureHarness extends AiSignalHarness {
      override name = HarnessId.Codex;
      async textSettings(model: string, values: Readonly<Record<string, unknown>>) {
        return AiResolvedTextSettingsSchema.parse({ modelId: model, maxOutputTokens: 2000, reasoning: values["reasoning"] });
      }
      override async *signals(context: AiAgentContext) {
        heard.push({ model: context.settings.modelId, reasoning: context.settings.reasoning, prompt: context.turn.messages.flatMap((message) => message.content.flatMap((part) => part.kind === "text" ? [part.text] : [])).join("\n") });
        yield aiModelFinished(AiTurnSchema.parse({
          message: aiMessageFromText(AiRole.ASSISTANT, "Answer from the selected harness."),
          stopReason: AiStopReason.EndTurn, usage: { inputTokens: 0, outputTokens: 0 },
        }));
        yield aiHarnessEnd(AiTurnOutcome.Completed);
      }
    }
    root.harnesses.register(HarnessId.Codex, { factory: () => new FixtureHarness() }, root);
    const conversation = mode === "conversation";
    const { session } = await host.createSession({ caller, ...(conversation ? { sessionType: COUNCIL_SESSION_TYPE } : {}) });
    const scope = { caller, sessionId: session.id };
    const topic = "Review this decision.";
    const roster = JSON.stringify({
      members: [
        { kind: MemberKind.Agent, agentId: "reviewer", harness: HarnessId.Codex, model: "review-native", reasoning: "high" },
        { kind: MemberKind.Model, harness: HarnessId.Codex, model: "custom-native", reasoning: "medium" },
      ],
      chair: { kind: MemberKind.Agent, agentId: "chair", harness: HarnessId.Codex, reasoning: "low" },
    });
    const started = await host.runCommand({ ...scope, command: conversation ? COUNCIL_CONFIGURE_COMMAND : "council:run",
      confirmed: true, arguments: conversation ? { roster } : { roster, focus: topic } });
    expect(started).toMatchObject({ ok: true });
    if (conversation) await host.startTurn({ ...scope, message: topic });
    const item = await until(async () => (await host.getTranscript(scope)).items.find((turn) =>
      turn.messages.some(({ message }) => aiMessageText(message).includes("Answer from the selected harness."))));
    expect(heard.slice(0, 2).sort((a, b) => a.model.localeCompare(b.model))).toEqual([
      { model: "custom-native", reasoning: "medium", prompt: expect.stringContaining("Review this decision.") },
      { model: "review-native", reasoning: "high", prompt: expect.stringContaining("Review this decision.") },
    ]);
    expect(heard[2]).toMatchObject({ model: "fake:scripted", reasoning: "low", prompt: expect.stringContaining("Answer from the selected harness.") });
    if (conversation) {
      expect(item.turn.harness).toBe(HarnessId.Codex);
      expect(await until(async () => (await host.getSession(scope)).session.title ?? undefined)).toBe("Review this decision");
      const { turn } = await host.generate({ ...scope, message: "Consider the follow-up." });
      expect((await host.listOperationRuns({ ...scope, turnId: turn.id, operation: OPERATIONS["title.generate"].id })).items)
        .toMatchObject([{ status: OperationRunStatus.Failed }]);
      expect((await host.getSession(scope)).session.title).toBe("Review this decision");
    }
  } finally {
    await host.dispose();
  }
}, 20_000);

test("stopping a Council chat turn aborts the council and leaves the next turn available", async () => {
  const host = await openCouncilHost();
  try {
    const port = host.councilPort;
    let activeSignal: AbortSignal | undefined;
    let waiting = true;
    spyOn(port, "invoke").mockImplementation(async ({ signal }) => {
      if (!waiting) return { text: "Council can reply again." };
      activeSignal = signal;
      return await new Promise((_, reject) => signal.addEventListener("abort", () => reject(signal.reason), { once: true }));
    });
    Object.defineProperty(host, "councilPort", { value: port });
    const { session } = await host.createSession({ caller, sessionType: COUNCIL_SESSION_TYPE });
    const scope = { caller, sessionId: session.id };
    registerCouncilAgents(host, ["reviewer"]);
    const agent = { kind: MemberKind.Agent, agentId: "reviewer", harness: HARNESS_NAME };
    expect(await host.runCommand({ ...scope, command: COUNCIL_CONFIGURE_COMMAND, confirmed: true, arguments: {
      roster: JSON.stringify({ members: [agent], chair: agent }),
    } })).toMatchObject({ ok: true });

    await host.startTurn({ ...scope, message: "Wait for Council" });
    const { signal, turn } = await until(async () => {
      const live = (await host.getTranscript(scope)).items[0]?.turn;
      const signal = activeSignal;
      return live !== undefined && signal !== undefined ? { turn: live, signal } : undefined;
    });
    await host.cancelTurn({ ...scope, turnId: turn.id });
    await until(async () => signal.aborted ? true : undefined);
    waiting = false;
    await host.startTurn({ ...scope, message: "Try again" });
    const transcript = await until(async () => {
      const result = await host.getTranscript(scope);
      const messages = result.items.flatMap((item) => item.messages.map(({ message }) => aiMessageText(message)));
      return messages.some((text) => text.includes("The test answer.")) ? result : undefined;
    });
    expect(transcript.items.find((item) => item.turn.id === turn.id)?.turn.state).toBe(SessionTurnState.Canceled);
  } finally {
    await host.dispose();
  }
}, 20_000);

test("a Council board uses its selected input and executes the configured chair", async () => {
  const host = await openCouncilHost();
  const folder = mkdtempSync(join(tmpdir(), "council-board-"));
  const workspace = join(folder, "workspace");
  const projectRepo = join(folder, "repo");
  mkdirSync(workspace);
  mkdirSync(projectRepo);
  writeFileSync(join(workspace, "selected.txt"), "selected file content");
  writeFileSync(join(projectRepo, "repo.txt"), "selected granted file content");
  writeFileSync(join(folder, "outside.txt"), "outside file content");
  const workspaceOf = spyOn(host, "sessionWorkspace").mockResolvedValue({ path: workspace, exists: true });
  const reachOf = spyOn(host, "sessionReach").mockResolvedValue([{ path: projectRepo, access: WorkspaceAccess.Ask }]);
  try {
    const root = host.kernel.root;
    root.skills.register("shared-fixture", { description: "Selected in the composer", render: () => "shared skill content" }, root);
    root.skills.register("member-fixture", { description: "Selected on the member card", render: () => "member skill content" }, root);
    const { session } = await host.createSession({ caller, labels: { model: "fake:scripted" } });
    const scope = { caller, sessionId: session.id };
    const chair = { kind: MemberKind.Model, model: "fake:scripted", tools: [BuiltinTool.FileRead], systemPrompt: "Summarize the reports." };
    const result = await host.runCommand({ ...scope, command: "council:run", confirmed: true, arguments: {
      focus: "Check the deployment",
      roster: JSON.stringify({ members: [{ kind: MemberKind.Model, model: "", skills: ["member-fixture"], systemPrompt: "Look for risks." }], chair }),
      references: JSON.stringify([
        { kind: ContextReferenceKind.File, id: "selected.txt" },
        { kind: ContextReferenceKind.File, id: join(projectRepo, "repo.txt") },
        { kind: ContextReferenceKind.File, id: "../outside.txt" },
        { kind: ContextReferenceKind.Skill, id: "shared-fixture" },
      ]),
    } });
    if (result.kind !== "action" || !result.ok || result.effects[0] === undefined) throw new Error("Council did not start");
    const run = await until(async () => {
      const { data } = await host.pluginDataGet({ ...scope, plugin: "council", collection: "runs", scopeKind: "session", scopeId: session.id, id: result.effects[0]! });
      const record = data as unknown as CouncilRun;
      if (record.state.phase === RunPhase.Failed) throw new Error(`Council failed: ${record.state.failure.kind}`);
      return record.state.phase === RunPhase.Completed ? record : undefined;
    });
    expect(run.chair).toEqual({ ...chair, personalitySnapshot: null });
    const metadata = { model: "fake:scripted", totalTokens: 135, elapsedMs: expect.any(Number), endedAt: expect.any(String) };
    if (run.state.phase !== RunPhase.Completed) throw new Error("Missing Council answer.");
    const chairId = run.state.answer.childSessionId!;
    const childId = run.memberSessions?.[0]!;
    const child = await host.getSession({ caller, sessionId: childId });
    const lead = await host.getSession({ caller, sessionId: chairId });
    expect(child.session.parentSessionId).toBe(chairId);
    expect(lead.session.parentSessionId).toBe(session.id);
    expect(child.session.parentTurnId).not.toBeNull();
    expect(run.state).toMatchObject({
      members: [{ status: MemberStatus.Completed, reply: metadata }],
      answer: metadata,
    });
    const transcript = await host.getTranscript({ caller, sessionId: childId });
    const question = transcript.items
      .flatMap((turn) => turn.messages)
      .find(({ message }) => message.role === AiRole.USER);
    expect(question).toBeDefined();
    const sent = aiMessageText(question!.message);
    expect(sent).toContain("selected file content");
    expect(sent).toContain("selected granted file content");
    expect(sent).not.toContain("shared skill content");
    expect(sent).not.toContain("member skill content");
    expect(transcript.items[0]?.turn.request["instructions"]).toContain("shared skill content");
    expect(transcript.items[0]?.turn.request["instructions"]).toContain("member skill content");
    expect(sent).not.toContain("outside file content");
  } finally {
    reachOf.mockRestore();
    workspaceOf.mockRestore();
    await host.dispose();
    rmSync(folder, { recursive: true, force: true });
  }
}, 20_000);

test("a Council question and synthesis outlast a preset's legacy timeout while chat stays available", async () => {
  const host = await openCouncilHost();
  try {
    const root = host.kernel.root;
    root.skills.register("chair-fixture", { description: "Selected in Council defaults", render: () => "preset chair skill content" }, root);
    const port = host.councilPort;
    Object.defineProperty(host, "councilPort", { value: {
      ...port,
      coordinate: (input: Parameters<typeof port.coordinate>[0], prepare: Parameters<typeof port.coordinate>[1]) => port.coordinate(input, async (parent) => {
        const reports = await prepare(parent);
        await Bun.sleep(1_100);
        input.signal.throwIfAborted();
        return reports;
      }),
      invoke: async (input: Parameters<typeof port.invoke>[0]) => input.member.kind === MemberKind.Agent
        ? { text: await input.ask!(AiQuestionAskSchema.parse({
          id: "ask:environment", subject: { kind: "tool_call", id: "environment" }, title: "Deployment",
          questions: [{ id: "env", title: "Which environment?", options: [{ id: "stage", title: "Use staging" }] }],
        }), "fake:scripted", null, input.signal) }
        : { text: input.prompt.includes("Use staging") ? "Check staging" : "Before the reply" },
    } });
    const { session } = await host.createSession({ caller, labels: { model: "fake:scripted" } });
    const scope = { caller, sessionId: session.id };
    const preset = await host.pluginDataCreate({
      caller, plugin: COUNCIL_ID, collection: CouncilCollection.Presets, scopeKind: "user",
      data: { ...builtInPreset("code-plan", "fake:scripted")!, timeoutSeconds: 1, chairSkills: ["chair-fixture"], chairSystemPrompt: "Summarize the evidence." },
    });
    const result = await host.runCommand({ ...scope, command: "council:run", confirmed: true, arguments: { preset: preset.id, members: 1, focus: "Check the deployment" } });
    if (result.kind !== "action" || !result.ok || result.effects[0] === undefined) throw new Error("Council did not start");
    const runId = result.effects[0];
    const readRun = async () => (await host.pluginDataGet({ caller, plugin: "council", collection: "runs", scopeKind: "session", scopeId: session.id, id: runId })).data as unknown as CouncilRun;
    const pending = await until(async () => (await readRun()).questions?.find((one) => one.status === CouncilQuestionStatus.Pending));
    expect(await host.startTurn({ ...scope, message: "Meanwhile, discuss another topic." })).toMatchObject({ turn: expect.anything() });
    await Bun.sleep(1_100);
    expect(pending.model).toBe("fake:scripted");
    const args = { run: runId, question: pending.id, replies: JSON.stringify([{ questionId: "env", chosen: ["stage"] }]) };
    expect(await host.runCommand({ ...scope, command: "council:reply", arguments: { ...args, replies: "[]" } })).toMatchObject({ ok: false });
    expect(await host.runCommand({ ...scope, command: "council:reply", arguments: args })).toMatchObject({ ok: true });
    const completed = await until(async () => {
      const { state } = await readRun();
      return state.phase === RunPhase.Completed && state.delivery === "delivered" ? state : undefined;
    });
    expect(completed).toMatchObject({
      members: [{ status: MemberStatus.Completed, reply: { text: expect.stringContaining("Use staging") } }],
      answer: { text: "The test answer.", childSessionId: expect.any(String) },
    });
    const savedRun = await readRun();
    expect(savedRun.chair).toMatchObject({ skills: ["chair-fixture"], systemPrompt: "Summarize the evidence." });
    expect(await host.runCommand({ ...scope, command: "council:reply", arguments: args })).toMatchObject({ ok: false });
  } finally {
    await host.dispose();
  }
}, 20_000);

const completed = { status: MemberStatus.Completed, reply: { text: "One reply" } } as const;
const pending = { status: MemberStatus.Pending } as const;
const deliberating = { phase: RunPhase.Deliberating, members: [completed, pending] } as const;
const chairFailed = { phase: RunPhase.Failed, members: [completed], failure: { kind: "chair", attempt: 1 } } as const;
const retried = { phase: RunPhase.Synthesizing, members: [completed], attempt: 2 } as const;

test.each<readonly [string, RunState, RunEvent, number, RunState]>([
  ["the last member settles with quorum", deliberating, { kind: RunEventKind.MemberSettled, index: 1, result: { status: MemberStatus.Failed, reason: "No reply" } }, 1,
    { phase: RunPhase.Synthesizing, members: [completed, { status: MemberStatus.Failed, reason: "No reply" }], attempt: 1 }],
  ["the last member settles below quorum", deliberating, { kind: RunEventKind.MemberSettled, index: 1, result: { status: MemberStatus.Failed, reason: "No reply" } }, 2,
    { phase: RunPhase.Failed, members: [completed, { status: MemberStatus.Failed, reason: "No reply" }], failure: { kind: "quorum" } }],
  ["cancel holds replies", deliberating, { kind: RunEventKind.Canceled }, 1,
    { phase: RunPhase.Canceled, members: [completed, { status: MemberStatus.Canceled }] }],
  ["a failed member run again is working again", { phase: RunPhase.Deliberating, members: [{ status: MemberStatus.Failed, reason: "No reply" }, pending] }, { kind: RunEventKind.MemberReopened, index: 0 }, 1,
    { phase: RunPhase.Deliberating, members: [pending, pending] }],
  ["a timed out member run again is working again", { phase: RunPhase.Deliberating, members: [{ status: MemberStatus.TimedOut }, completed] }, { kind: RunEventKind.MemberReopened, index: 0 }, 1,
    { phase: RunPhase.Deliberating, members: [pending, completed] }],
  ["a completed member stays completed", deliberating, { kind: RunEventKind.MemberReopened, index: 0 }, 1, deliberating],
  ["a failed member reopens a run that missed its quorum", { phase: RunPhase.Failed, members: [completed, { status: MemberStatus.Failed, reason: "No reply" }], failure: { kind: "quorum" } }, { kind: RunEventKind.MemberReopened, index: 1 }, 2,
    { phase: RunPhase.Deliberating, members: [completed, pending] }],
  ["a canceled run does not reopen", { phase: RunPhase.Canceled, members: [{ status: MemberStatus.Failed, reason: "No reply" }] }, { kind: RunEventKind.MemberReopened, index: 0 }, 1,
    { phase: RunPhase.Canceled, members: [{ status: MemberStatus.Failed, reason: "No reply" }] }],
  ["retry keeps member replies", chairFailed, { kind: RunEventKind.ChairRetried }, 1, retried],
  ["late chair answer", retried, { kind: RunEventKind.ChairCompleted, attempt: 1, answer: { text: "Stale" } }, 1, retried],
])("Council transition: %s", (_label, state, event, minimum, expected) => {
  expect(stepRun(state, event, minimum)).toEqual(expected);
});
