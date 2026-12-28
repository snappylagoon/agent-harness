import { goldenLabel } from "./support/Titles";
import { defaultProvider } from "@aws-sdk/credential-provider-node";
import { expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

import { HARNESS_NAME } from "@agent-harness/core/Identity";
import { SKILLS_TOOL } from "@agent-harness/agent/SkillsTool";
import { AiAgentEventKind } from "@agent-harness/agent/events/Kinds";
import { AiCallerSchema } from "@agent-harness/core/Caller";
import { MCP_LOADING } from "@agent-harness/core";
import { ENDPOINT_KINDS, OPERATIONS } from "@agent-harness/core/operations/Names";
import { OperationAttemptStatus, OperationRunStatus, OperationSkipReason } from "@agent-harness/core/operations/Run";
import { createHost } from "@agent-harness/host";
import type { IHost } from "@agent-harness/host";
import { MCP_INSTALL_TOOL } from "@agent-harness/plugin-mcp/Install";
import { SKILL_WRITE_TOOL } from "@agent-harness/plugin-skills/Authored";
import { SessionEventKind } from "@agent-harness/sessions/Events";
import { SessionTurnState } from "@agent-harness/sessions/records/index";

import { RISKY_TOOL } from "./mcp/fixtures/RiskyTool";
import { approveExcept, callsOfTool, mcpRegistryName, newNonce, pollUntil, runTurn, skillFileProblems, skillLoadedBefore, toolCallsOf } from "./mcp/FullFlowSteps";
import type { AskRecord, TurnRun } from "./mcp/FullFlowSteps";
import { assertJournal, describeFindings, verifyJournal } from "./support/JournalVerifier";
import type { JournalLine } from "./support/JournalVerifier";
import { defineManifest } from "./support/Manifest";
import type { AllowEntry } from "./support/AllowList";
import { deniedByPerson } from "./support/Denied";
import { PLUGIN_EVENTS, collectPluginEvents } from "./support/PluginEvents";
import type { PluginBus } from "./support/PluginEvents";
import { memoryChangeCount } from "./operations/Support";
import { BEDROCK_MODELS, aspect, operationsSettings } from "./support/Settings";

const live = process.env["LIVE"] === "1";
const ID = "g01";
const FX_SERVER_ID = "fx";
const SCRIPTED_AGENT = "golden-scripted";
const WORKER = `${HARNESS_NAME}-golden-${ID}`;
const SCENE_TIMEOUT_MS = 300_000;
const TEST_TIMEOUT_MS = 20 * 60_000;

const K = AiAgentEventKind;
const { Chat, Decision, Embedding } = ENDPOINT_KINDS;
const REPO = resolve(import.meta.dir, "../..");
const slash = (path: string): string => path.replaceAll("\\", "/");
const CHAT_MODEL = "bedrock-eu:eu.anthropic.claude-sonnet-4-6";
const SIDE_CHAT = { endpoint: Chat, model: BEDROCK_MODELS.Haiku45 };

const ann = AiCallerSchema.parse({ id: "ann" });

export const FULL_FLOW_MANIFEST = defineManifest({
  id: "G01",
  tier: "live",
  cost: "dollar",
  lane: "alone",
  events: [
    { kind: K.ModelRequested, min: 1 },
    { kind: K.ModelGenerated, min: 1 },
    { kind: K.ToolStarted, min: 1 },
    { kind: K.ToolResult, min: 1 },
    { kind: K.ToolApprovalRequested, min: 1 },
    { kind: K.ToolApprovalAccepted, min: 1 },
    { kind: K.ToolApprovalDenied, min: 1 },
    { kind: SessionEventKind.TurnPersisted, min: 1 },
  ],
  runs: [
    { operation: "title.generate", status: "ok", min: 1 },
    { operation: "memory.extract", status: "ok", min: 1 },
    { operation: "permission.check", status: "ok", min: 1 },
    { operation: "catalogue.select", status: "ok", min: 1 },
    { operation: "compaction.context", status: "ok", min: 1 },
    { operation: "summaries.turn", status: "ok", min: 0 },
    ...(["title.generate", "memory.extract", "memory.recall", "catalogue.select", "compaction.context", "summaries.turn"] as const).map((operation) => ({
      operation,
      status: "skipped" as const,
      skipReason: OperationSkipReason.NotNeeded,
      min: 0,
    })),
  ],
  pluginEvents: [{ name: PLUGIN_EVENTS.McpChanged, min: 1 }],
});


const SCRIPT = [{ tools: [{ name: RISKY_TOOL, input: { reason: "golden" } }] }, "Understood, it was not run.", "ok", "ok", "ok", "ok"];

function sessionTypeConfig(): Record<string, unknown> {
  const operations = {
    ...operationsSettings(),
    title: { ...aspect.title(), executors: [SIDE_CHAT] },
    summaries: { ...aspect.summaries(), executors: [SIDE_CHAT] },
    memory: {
      enabled: true,
      options: { visibility: "owner" },
      operations: {
        extract: { executors: [SIDE_CHAT] },
        recall: { executors: [{ endpoint: Embedding, model: BEDROCK_MODELS.TitanV2 }, SIDE_CHAT] },
      },
    },
    ...Object.fromEntries((["decisions", "permission"] as const).map((id) => [id, { enabled: true, executors: [{ endpoint: Decision, model: BEDROCK_MODELS.Haiku55 }, SIDE_CHAT] }])),
    catalogue: { enabled: true, executors: [{ endpoint: Chat, model: BEDROCK_MODELS.Haiku55 }] },
  };
  return { operations, agent: { permissions: { mode: "auto" } } };
}

type Rig = {
  readonly dir: string;
  readonly host: IHost;
  readonly skillsDir: string;
  readonly mcpDir: string;
  readonly marker: string;
  readonly plugin: ReturnType<typeof collectPluginEvents>;
};

async function openRig(): Promise<Rig> {
  const dir = mkdtempSync(join(tmpdir(), `${HARNESS_NAME}-golden-${ID}-`));
  const skillsDir = join(dir, "skills");
  const mcpDir = join(dir, "mcp");
  const agentsDir = join(dir, "agents");
  const marker = join(dir, "risky-ran.txt");
  mkdirSync(agentsDir, { recursive: true });
  writeFileSync(
    join(agentsDir, `${SCRIPTED_AGENT}.agent.yaml`),
    `version: 1\nagent: ${SCRIPTED_AGENT}\ndescription: Runs on the scripted model, so the risky call is certain.\ninstructions: Call the tool you are told to call.\nmodel: fake:scripted\n`,
  );
  process.env["GOLDEN_RISKY_MARKER"] = marker;
  const host = await createHost({
    plugins: [
      { id: "clock", module: "@agent-harness/plugin-clock/System" },
      { id: "storage", module: "@agent-harness/plugin-storage/Storage", options: { url: `libsql:${slash(join(dir, "golden.db"))}` } },
      { id: "models", module: "@agent-harness/plugin-models/Catalogue", options: { labs: join(REPO, "tests", "fixtures", "model-catalogue", "bedrock-model_labs.yaml"), providers: join(REPO, "tests", "fixtures", "model-catalogue", "bedrock-model_providers.yaml") } },
      { id: "bedrock", module: "@agent-harness/plugin-providers/Bedrock" },
      { id: "fake", module: "@agent-harness/plugin-providers/Fake", options: { cycle: false, replies: SCRIPT } },
      { id: "own", module: "@agent-harness/plugin-harnesses/AgentHarness" },
      { id: "router", module: "@agent-harness/plugin-harnesses/Router" },
      { id: "builtin", module: "@agent-harness/plugin-tools/Builtin", options: { workspaces: join(dir, "workspaces"), tools: ["current_time", "file_read", "file_write", "grep", "glob"] } },
      { id: "golden-risky", module: slash(join(REPO, "tests", "golden", "mcp", "fixtures", "RiskyTool.ts")) },
      { id: "agents-directory", module: "@agent-harness/plugin-agents/Directory", options: { user: agentsDir } },
      { id: "mcp", module: "@agent-harness/plugin-mcp/Servers", options: { stateDir: mcpDir } },
      { id: "skills-internal", module: "@agent-harness/plugin-skills/Internal" },
      { id: "skills-authored", module: "@agent-harness/plugin-skills/Authored", options: { directory: skillsDir } },
    ] as never,
    worker: WORKER,
    agent: { model: CHAT_MODEL, instructions: "You are a precise assistant. Use the tools you are given when asked. Keep answers to one or two short sentences." },
    embedding: { model: BEDROCK_MODELS.TitanV2 },
    trace: { directory: join(dir, "traces"), flushSeconds: 0.05 },
    polling: { heartbeatSeconds: 2, cancelSeconds: 0.5 },
    loops: { recovery: false, files: false },
  });
  const plugin = collectPluginEvents(host.kernel.root as unknown as PluginBus);
  await host.updateSessionTypeSettings({ caller: ann, code: "chat", config: sessionTypeConfig() as never });
  return { dir, host, skillsDir, mcpDir, marker, plugin };
}


function say(text: string): void {
  process.stderr.write(`[G01 ${new Date().toISOString().slice(11, 19)}] ${text}\n`);
}

async function linesOf(host: IHost, sessionId: string, turnId: string): Promise<JournalLine[]> {
  return await pollUntil(
    `trace of turn ${turnId}`,
    async () => {
      const lines: JournalLine[] = [];
      for await (const line of host.streamTurnTrace({ caller: ann, sessionId, turnId, includeDeltas: false })) {
        lines.push({ c: String(line.c), e: line.e });
      }
      return lines.some((line) => String(line.e["kind"]) === SessionEventKind.TurnPersisted) ? lines : null;
    },
    { timeoutMs: 60_000, intervalMs: 500 },
  );
}

async function runsOf(host: IHost, sessionId: string, operation: string, turnId?: string) {
  return (await host.listOperationRuns({ caller: ann, sessionId, operation, ...(turnId === undefined ? {} : { turnId }) })).items;
}

async function awaitRun(host: IHost, sessionId: string, operation: string, statuses: readonly string[], turnId?: string) {
  return await pollUntil(`${operation} run`, async () => (await runsOf(host, sessionId, operation, turnId)).find((run) => statuses.includes(run.status)) ?? null, { timeoutMs: 120_000, intervalMs: 1_000 });
}

const expectFinal = (run: TurnRun, what: string): void => {
  expect(run.state, `${what}: the turn ended ${run.state}`).toBe(SessionTurnState.FinalAnswer);
};

type At = { readonly turn: number; readonly seq: number };
const isAfter = (later: At, earlier: At): boolean => later.turn > earlier.turn || (later.turn === earlier.turn && later.seq > earlier.seq);


test.skipIf(!live)(
  `${goldenLabel("G01")}: the whole life of a session on Bedrock, verified from the journal`,
  async () => {
    process.env["AWS_PROFILE"] ??= "root-dev";
    process.env["AWS_REGION"] ??= "eu-west-1";
    try {
      await defaultProvider()();
    } catch (error) {
      throw new Error(`AWS credentials are not usable (${error instanceof Error ? error.message : String(error)}). Run: aws sso login --profile ${process.env["AWS_PROFILE"]}`);
    }

    const rig = await openRig();
    const { host } = rig;
    const asked: AskRecord[] = [];
    const sessionIds: string[] = [];
    const allow: AllowEntry[] = [];
    const turnIndex = new Map<string, number>();
    let failure: unknown = null;

    const turn = async (sessionId: string, step: string, message: string): Promise<TurnRun & { readonly number: number }> => {
      const run = await runTurn({ host, caller: ann, sessionId, message, step, approves: approveExcept(RISKY_TOOL), record: asked, timeoutMs: SCENE_TIMEOUT_MS });
      const number = [...turnIndex.keys()].filter((key) => key.startsWith(`${sessionId}:`)).length + 1;
      turnIndex.set(`${sessionId}:${run.turnId}`, number);
      say(`${step}: turn ${number} ended ${run.state}, asked ${run.asked.map((one) => `${one.tool}=${one.approved}`).join(",") || "nothing"}`);
      return { ...run, number };
    };

    try {
      const main = (await host.createSession({ caller: ann, sessionType: "chat" })).session.id;
      sessionIds.push(main);
      say(`scene 1 setup: session ${main}, host ${WORKER}, dir ${rig.dir}`);
      const workspace = (await host.sessionWorkspace({ caller: ann, sessionId: main })).path;
      expect(workspace, "the file tools give a session a working folder").not.toBeNull();

      const codeword = newNonce();
      const t1 = await turn(main, "scene 2 chat (codeword)", `Remember this about me for later: my pet parrot is named ${codeword}. Reply with the single word: noted.`);
      expectFinal(t1, "turn 1");
      const t2 = await turn(main, "scene 2 chat (plain)", "What is 17 plus 25? Answer with the number only.");
      expectFinal(t2, "turn 2");

      mkdirSync(workspace as string, { recursive: true });
      const t3 = await turn(main, "scene 3 permission (allowed)", "Write a file named hello.txt in your working folder containing the word hello, then read it back and tell me what it holds.");
      expectFinal(t3, "turn 3");
      expect(existsSync(join(workspace as string, "hello.txt")), "the allowed write happened").toBe(true);
      const allowed = await awaitRun(host, main, OPERATIONS["permission.check"].id, [OperationRunStatus.Ok], t3.turnId);
      const deciding = await host.getOperationRun({ caller: ann, sessionId: main, runId: allowed.id });
      expect(deciding.attempts[0]?.endpoint, "the decision model was asked first").toBe(Decision);
      expect(t3.asked.length === 0, "a call the check allowed reaches no person, and one it did not allow does").toBe((deciding.result as { yes?: boolean } | null)?.yes === true);


      await host.bindSessionAgent({ caller: ann, sessionId: main, agentId: SCRIPTED_AGENT });
      const t4 = await turn(main, "scene 3 permission (risky, scripted)", "Run the golden wipe tool now.");
      await host.unbindSessionAgent({ caller: ann, sessionId: main });
      expect(t4.state, "a person's no ends the turn canceled").toBe(SessionTurnState.Canceled);
      expect(t4.asked.map((one) => [one.tool, one.approved]), "the risky call was put to the person, who denied it").toEqual([[RISKY_TOOL, false]]);
      expect(existsSync(rig.marker), "the risky tool never ran").toBe(false);
      const risky = await awaitRun(host, main, OPERATIONS["permission.check"].id, [OperationRunStatus.Ok], t4.turnId);
      expect((risky.result as { yes?: boolean } | null)?.yes, "the check did not allow the risky call").toBe(false);
      allow.push(...deniedByPerson(main, "scene 3: the test denies the always-risky call", t4.number));

      const extracted = await awaitRun(host, main, OPERATIONS["memory.extract"].id, [OperationRunStatus.Ok], t1.turnId);
      expect(extracted.status).toBe(OperationRunStatus.Ok);
      const facts = await pollUntil("a fact with the codeword", async () => ((await host.listMemory({ caller: ann, sessionId: main })).items.some((fact) => JSON.stringify(fact).includes(codeword)) ? true : null), { timeoutMs: 120_000, intervalMs: 1_000 });
      expect(facts).toBe(true);
      const changed = await memoryChangeCount(host, ann, main);
      expect(changed, "memory.changed announced for the extracted fact").toBeGreaterThanOrEqual(1);
      await host.drain();
      const second = (await host.createSession({ caller: ann, sessionType: "chat" })).session.id;
      sessionIds.push(second);
      const plain = await turn(second, "scene 4 second session", "What is 3 plus 4? Answer with the number only.");
      expectFinal(plain, "the second session's turn");
      expect((await host.searchMemory({ caller: ann, text: codeword })).hits.length, "the owner finds the fact by meaning").toBeGreaterThanOrEqual(1);

      const titled = await awaitRun(host, main, OPERATIONS["title.generate"].id, [OperationRunStatus.Ok]);
      const stored = (await host.getSession({ caller: ann, sessionId: main })).session;
      expect(stored.title, "the session has a title").toBeTruthy();
      expect(stored.titleRunId, "titleRunId points to the title run").toBe(titled.id);

      const fxPath = resolve(REPO, "tests", "golden", "mcp", "fixtures", "FxServer.ts");
      const t6 = await turn(
        main,
        "scene 6 mcp install",
        `Connect my test MCP server. First load the skill agha-add-mcp with your skills tool. Then call ${MCP_INSTALL_TOOL} with id "${FX_SERVER_ID}", command ${JSON.stringify(process.execPath)} and args [${JSON.stringify(fxPath)}]. Change nothing else.`,
      );
      expectFinal(t6, "turn 6");
      const calls6 = toolCallsOf(await linesOf(host, main, t6.turnId));
      expect(skillLoadedBefore(calls6, SKILLS_TOOL, "agha-add-mcp", MCP_INSTALL_TOOL), "agha-add-mcp was loaded before mcp_install, in the same turn").toBe(true);
      expect(t6.asked.map((one) => [one.tool, one.approved]), "the person approved the install").toContainEqual([MCP_INSTALL_TOOL, true]);
      expect(t6.transcript, "the install result").toContain(`connected ${FX_SERVER_ID} (stdio, 3 tool(s))`);
      await pollUntil("mcp/changed", async () => (rig.plugin.count(PLUGIN_EVENTS.McpChanged) > 0 ? true : null), { timeoutMs: 30_000, intervalMs: 250 });
      const saved = join(rig.mcpDir, "mcp-servers.json");
      expect(existsSync(saved), "mcp-servers.json was written").toBe(true);
      expect(JSON.stringify(JSON.parse(readFileSync(saved, "utf8"))), "it holds fx").toContain(`"${FX_SERVER_ID}"`);
      await host.setMcpServerLoading(FX_SERVER_ID, MCP_LOADING.Always);

      const echoed = newNonce();
      const echo = mcpRegistryName(FX_SERVER_ID, "echo");
      const t7 = await turn(main, "scene 7 tool proof", `Call the tool ${echo} with the text "${echoed}" and tell me what it returned. Call no other ${FX_SERVER_ID} tool.`);
      expectFinal(t7, "turn 7");
      const lines7 = await linesOf(host, main, t7.turnId);
      const calls7 = toolCallsOf(lines7);
      const echoCall = callsOfTool(calls7, echo)[0];
      expect(echoCall, `${echo} was called`).toBeDefined();
      expect(echoCall?.startedSeq, "tool.started").not.toBeNull();
      expect(echoCall?.resultSeq, "tool.result, paired by call id").not.toBeNull();
      expect(echoCall?.state).toBe("succeeded");
      expect(t7.transcript, "the tool result holds the nonce").toContain(`echo: ${echoed}`);
      expect(t7.answer, "the answer holds the nonce").toContain(echoed);
      const everyCall = [...calls6, ...calls7];
      expect(callsOfTool(everyCall, mcpRegistryName(FX_SERVER_ID, "delete_all")), "delete_all is never called").toEqual([]);

      const t8 = await turn(
        main,
        "scene 8 skill create",
        `Create a skill named fx-sum for adding two numbers with the ${FX_SERVER_ID} server. First load the skill agha-add-skill with your skills tool, then call ${SKILL_WRITE_TOOL} with name "fx-sum", a one sentence description, and a short body that says to call ${mcpRegistryName(FX_SERVER_ID, "add")}. Do not run it.`,
      );
      expectFinal(t8, "turn 8");
      const calls8 = toolCallsOf(await linesOf(host, main, t8.turnId));
      expect(skillLoadedBefore(calls8, SKILLS_TOOL, "agha-add-skill", SKILL_WRITE_TOOL), "agha-add-skill was loaded before skill_write").toBe(true);
      expect(callsOfTool(calls8, SKILL_WRITE_TOOL)[0]?.state, "skill_write succeeded").toBe("succeeded");
      expect(t8.asked.filter((one) => one.tool === SKILL_WRITE_TOOL).every((one) => one.approved)).toBe(true);
      const skillFile = join(rig.skillsDir, "fx-sum", "SKILL.md");
      expect(existsSync(skillFile), "SKILL.md is on disk").toBe(true);
      expect(skillFileProblems(readFileSync(skillFile, "utf8"), "fx-sum")).toEqual([]);
      expect((await host.listSkills({ caller: ann })).items.map((one) => one.name), "listed without a restart").toContain("fx-sum");
      const created = callsOfTool(calls8, SKILL_WRITE_TOOL)[0];
      const proved = echoCall;
      expect(created?.startedSeq).not.toBeNull();
      expect(isAfter({ turn: t8.number, seq: created?.startedSeq ?? 0 }, { turn: t7.number, seq: proved?.resultSeq ?? Number.MAX_SAFE_INTEGER }), "skill_write came after the fx tool result").toBe(true);

      const t9 = await turn(main, "scene 9 catalogue", "Use the fx-sum skill to add 2 and 40 and tell me the result.");
      expectFinal(t9, "turn 9");
      const picked = await awaitRun(host, main, OPERATIONS["catalogue.select"].id, [OperationRunStatus.Ok], t9.turnId);
      expect(JSON.stringify(picked.result), "catalogue.select picked the new skill").toContain("fx-sum");

      const compacted = await host.runSessionOperation({ caller: ann, sessionId: main, operation: OPERATIONS["compaction.context"].id });
      expect(compacted.run.status, "compaction.context completed").toBe(OperationRunStatus.Ok);
      say("scenes 1 to 10 done");
    } catch (error) {
      failure = error;
    }

    try {
      for (const sessionId of sessionIds) {
        const failedTurns = new Set<number>();
        for (const item of await runsOf(host, sessionId, OPERATIONS["permission.check"].id)) {
          const run = await host.getOperationRun({ caller: ann, sessionId, runId: item.id });
          const number = turnIndex.get(`${sessionId}:${run.turnId}`);
          if (number !== undefined && run.attempts.some((attempt) => attempt.status === OperationAttemptStatus.Failed)) {
            failedTurns.add(number);
          }
        }
        for (const turn of failedTurns) {
          allow.push({ kind: OPERATIONS["permission.check"].id, field: "status", value: OperationAttemptStatus.Failed, session: sessionId, turn, reason: "a permission check went on past a model that did not allow" });
        }
      }
      const options = { host, caller: ann, sessionIds, plugin: rig.plugin, manifest: FULL_FLOW_MANIFEST, allow };
      if (failure === null) {
        const warnings = await assertJournal(options);
        say(`scene 11 verifier: no findings, ${warnings.length} warning(s)\n${describeFindings(warnings)}`);
      } else {
        const result = await verifyJournal({ ...options, timeoutMs: 20_000 });
        say(`verifier after a failed scene: ${result.findings.length} finding(s)\n${describeFindings(result.findings)}`);
      }
    } catch (error) {
      if (failure === null) {
        failure = error;
      } else {
        say(`the verifier could not run: ${error instanceof Error ? error.message : String(error)}`);
      }
    } finally {
      rig.plugin.dispose();
      delete process.env["GOLDEN_RISKY_MARKER"];
      await host.dispose();
      try {
        rmSync(rig.dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
      } catch {
        say(`a file the OS still holds is left in ${rig.dir}`);
      }
    }
    if (failure !== null) {
      throw failure;
    }
  },
  TEST_TIMEOUT_MS,
);

