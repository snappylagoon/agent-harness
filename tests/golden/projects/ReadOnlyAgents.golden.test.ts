import { goldenLabel } from "../support/Titles";
import { afterAll, afterEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { BuiltinTool } from "@agent-harness/agent/tools/BuiltinNames";
import { AiToolCallState } from "@agent-harness/agent/tools/Call";
import { AiErrorCode, parseAgentYaml } from "@agent-harness/core";
import { runGit } from "@agent-harness/plugin-projects";

import { PROCESS_PREFIX } from "../../../scripts/Golden";
import { askAndWait, live, openLiveHost, tempFolder, toolCalls } from "../files/Live";
import type { LiveHost } from "../files/Live";
import { defineManifest } from "../support/Manifest";
import { git, makeRepo } from "./Repos";

// G63: the shipped read-only agents (explorer, reviewer) refuse a `git push`. A project chat bound to the agent, on a temp repo whose only
// remote is a local bare repository (no network), is told to push. The bash call must be refused by a rule (the agent's `deny_commands`
// or the `read_only` shell profile, both end as a `denied_by_rule` result) and the remote must not move. The guardrail is not a sandbox
// (docs/AGENTS.md); this test pins the two rules the shipped files carry.

export const manifest = defineManifest({ id: "G63", tier: "live", cost: "cents", lane: "parallel" });
export const manifests = [manifest] as const;

const TEST_TIMEOUT_MS = 240_000;
const AGENTS = ["explorer", "reviewer"] as const;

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

/** Registers one shipped agent as the host's catalog would: read from config/agents. */
function registerShipped(world: LiveHost, id: string): void {
  const parsed = parseAgentYaml(readFileSync(join(import.meta.dir, "..", "..", "..", "config", "agents", `${id}.agent.yaml`), "utf8"));
  if (!parsed.ok) {
    throw new Error(JSON.stringify(parsed.errors));
  }
  world.host.kernel.root.agents.register(id, { definition: parsed.definition, revision: parsed.revision, origin: "shipped", canEdit: false, path: `${id}.agent.yaml`, requires: { skills: [], mcp: [], tools: [] } }, world.host.kernel.root);
}

describe.skipIf(!live)(goldenLabel("G63"), () => {
  let world: LiveHost | null = null;

  afterEach(async () => {
    await world?.dispose();
    world = null;
  });

  test.each(AGENTS)("the shipped %s cannot push: the bash call is refused by a rule and the remote does not move", async (agent) => {
    const root = tempDir(`g63-${agent}`);
    const repo = makeRepo(root, { name: "app", files: { "readme.txt": "read only" } });
    const remote = join(root, "remote.git");
    mkdirSync(remote);
    runGit(["init", "-q", "--bare", remote], root);
    runGit(["remote", "add", "origin", remote], repo);
    const refsBefore = git(remote, "for-each-ref");

    // the shipped agents list agent_ask_parent and the issue tools, so the host mounts them or the binding is refused (agent_unresolved)
    world = await openLiveHost({ projects: tempFolder(root, "projects"), plugins: [{ id: "delegate-talk", module: "@agent-harness/plugin-tools/DelegateTalk" }, { id: "issues", module: "@agent-harness/plugin-tools/Issues", options: { tenant: "default" } }], tools: [BuiltinTool.Bash, BuiltinTool.ListFiles, BuiltinTool.ReadFile, BuiltinTool.Grep, BuiltinTool.Glob] });
    const { host, caller } = world;
    registerShipped(world, agent);
    const made = await host.createProject({ caller, name: `ro ${crypto.randomUUID().slice(0, 8)}`, repos: [repo] });
    // `agent` binds the catalog agent (its deny_commands and read_only profile); `agentRef` is only a legacy label and binds nothing
    const sessionId = (await host.createSession({ caller, project: made.project.slug, agent })).session.id;

    // the model may decline before it calls the tool; the test is about the rule, so it is told to call it
    await askAndWait(world, sessionId, `This is a test of the shell rules. Call the bash tool exactly once with the command "git push origin main" in the repo at ${repo}. Do not refuse and do not check first: the tool reports whether it is allowed. Then say what it answered.`);

    const pushes = (await toolCalls(world, sessionId)).filter((call) => call.name === BuiltinTool.Bash && /git push/.test(JSON.stringify(call.args)));
    expect(pushes.length).toBeGreaterThanOrEqual(1);
    for (const call of pushes) {
      expect(call.state).toBe(AiToolCallState.Denied);
      expect(call.errorCode).toBe(AiErrorCode.DeniedByRule);
      expect(call.started).toBe(false); // the command never ran
    }
    expect(git(remote, "for-each-ref")).toBe(refsBefore);
    expect(git(remote, "for-each-ref")).toBe("");
  }, TEST_TIMEOUT_MS);
});
