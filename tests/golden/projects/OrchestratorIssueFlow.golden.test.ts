import { goldenLabel } from "../support/Titles";
import { afterAll, afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { HookDecisionKind } from "@agent-harness/agent";
import { AiAgentEventKind } from "@agent-harness/agent/events/Kinds";
import { BuiltinTool } from "@agent-harness/agent/tools/BuiltinNames";
import { AiToolCallState } from "@agent-harness/agent/tools/Call";
import { ISSUE_WRITE, IssueEventKind, IssueState, parseAgentYaml } from "@agent-harness/core";
import { catalogDelegateName } from "@agent-harness/host/BoundAgent";
import { ISSUE_GATE_HOOK_ID, issueGateDecision } from "@agent-harness/plugin-issue-gate";

import { PROCESS_PREFIX } from "../../../scripts/Golden";
import { askAndWait, live, openLiveHost, tempFolder, toolCalls } from "../files/Live";
import type { LiveHost } from "../files/Live";
import { assertJournal } from "../support/JournalVerifier";
import { defineManifest } from "../support/Manifest";
import { makeRepo } from "./Repos";

// G62: the orchestrator's issue flow on a real model. A project chat bound to the shipped orchestrator gets a request that needs one
// explorer job. Structure only (tool calls and their arguments, issue states and events): the orchestrator files an issue, delegates
// with its number, the delegate tool returns a handle at once and the chat turn ends, then the child's result moves the issue to
// `in_review` with a comment. A delegation naming an unknown issue is refused, and one with no issue goes on, by `plugin:issue-gate:issue_before_delegation` (the bundled plugin issue-gate; a decision check, no model).

export const manifest = defineManifest({ id: "G62", tier: "live", cost: "cents", lane: "parallel", events: [{ kind: AiAgentEventKind.TurnEnded, min: 1 }] });
export const manifests = [manifest] as const;

const FINAL_ANSWER = "final_answer";
const TEST_TIMEOUT_MS = 360_000;
const RESULT_WAIT_MS = 180_000;
const POLL_MS = 1_000;
const EXPLORER = catalogDelegateName("explorer");

const dirs: string[] = [];
function tempDir(prefix: string): string {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), `${PROCESS_PREFIX}${prefix}-`)));
  dirs.push(dir);
  return dir;
}
afterAll(() => {
  for (const dir of dirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  }
});

/** Registers the shipped agents the flow needs, read from config/agents as the host's catalog would. */
function registerShipped(world: LiveHost): void {
  for (const id of ["orchestrator", "explorer"]) {
    const parsed = parseAgentYaml(readFileSync(join(import.meta.dir, "..", "..", "..", "config", "agents", `${id}.agent.yaml`), "utf8"));
    if (!parsed.ok) {
      throw new Error(JSON.stringify(parsed.errors));
    }
    world.host.kernel.root.agents.register(id, { definition: parsed.definition, revision: parsed.revision, origin: "shipped", canEdit: false, path: `${id}.agent.yaml`, requires: { skills: [], mcp: [], tools: [] } }, world.host.kernel.root);
  }
}

describe.skipIf(!live)(goldenLabel("G62"), () => {
  let world: LiveHost | null = null;

  afterEach(async () => {
    await world?.dispose();
    world = null;
  });

  test("the orchestrator files an issue, delegates with its number in the background, and the result moves the issue to review", async () => {
    const root = tempDir("g62");
    const repo = makeRepo(root, { name: "app", files: { "readme.txt": "orchestrator flow" } });
    world = await openLiveHost({
      projects: tempFolder(root, "projects"),
      tools: [BuiltinTool.Bash, BuiltinTool.FileRead, BuiltinTool.Grep, BuiltinTool.Glob],
      plugins: [
        { id: "issues", module: "@agent-harness/plugin-tools/Issues", options: { tenant: "default" } },
        { id: "issue-gate", module: "@agent-harness/plugin-issue-gate/IssueGate" },
      ],
    });
    const live = world;
    const { host, caller } = live;
    registerShipped(live);
    const made = await host.createProject({ caller, name: `flow ${crypto.randomUUID().slice(0, 8)}`, repos: [repo] });
    const sessionId = (await host.createSession({ caller, project: made.project.slug })).session.id;

    const asked = await askAndWait(live, sessionId, "Use one explorer to read readme.txt in the repo and tell me what it says. Make an issue for the job first. Do not read the file yourself.");
    expect(asked.state).toBe(FINAL_ANSWER);

    // the issue exists on the chat's board, and the delegate call carried its number
    const board = await host.listIssues({ caller, sessionId });
    expect(board.length).toBeGreaterThanOrEqual(1);
    const calls = await toolCalls(live, sessionId);
    expect(calls.some((call) => call.name === ISSUE_WRITE && call.state === AiToolCallState.Succeeded)).toBe(true);
    const delegation = calls.find((call) => call.name === EXPLORER);
    expect(delegation).toBeDefined();
    expect(board.map((view) => view.issue.number)).toContain(delegation!.args["issue"] as number);

    // the delegate tool returned at once (a handle, no result) and the chat turn ended while the child may still run
    expect(delegation!.state).toBe(AiToolCallState.Succeeded);
    expect(delegation!.resulted).toBe(true);

    // the child's result arrives: the issue goes to review with a comment of the result
    const number = delegation!.args["issue"] as number;
    const started = Date.now();
    let state: string = IssueState.Open;
    while (Date.now() - started < RESULT_WAIT_MS) {
      const found = (await host.listIssues({ caller, sessionId })).find((view) => view.issue.number === number);
      state = found?.issue.state ?? state;
      if (state === IssueState.InReview) {
        break;
      }
      await new Promise((resolve) => setTimeout(resolve, POLL_MS));
    }
    if (state !== IssueState.InReview) {
      throw new Error(`STALE: G62: issue #${number} did not reach ${IssueState.InReview} in ${RESULT_WAIT_MS} ms (it is ${state})`);
    }
    const issue = (await host.listIssues({ caller, sessionId })).find((view) => view.issue.number === number)!.issue;
    const events = await host.listIssueEvents({ caller, issueId: issue.id });
    expect(events.some((event) => event.kind === IssueEventKind.Commented && /readme|orchestrator flow/i.test(JSON.stringify(event.data ?? {})))).toBe(true);

    await assertJournal({ host, caller, sessionIds: [sessionId], manifest, allow: [] });
  }, TEST_TIMEOUT_MS);

  test.each([
    ["an issue number the project does not have is refused, and the reason names issue_write", { task: "read readme.txt", issue: 9 }, true],
    ["an explorer delegation with no issue goes on: it starts and leaves no task", { task: "read readme.txt" }, false],
  ])("%s", async (_name, toolInput, blocked) => {
    expect(ISSUE_GATE_HOOK_ID).toBe("issue_before_delegation");
    const lookups = { getIssue: async () => null, listIssues: async () => [], getSession: async () => ({ id: "s1", projectId: "p1" }), getProject: async () => null };
    const decision = await issueGateDecision({ toolInput, sessionId: "s1", lookups });
    expect(decision?.decision).toBe(blocked ? HookDecisionKind.Block : undefined);
    if (blocked) {
      expect(decision?.reason).toContain(ISSUE_WRITE);
    }
  });
});
