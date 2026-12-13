import { goldenLabel } from "../support/Titles";
import { afterAll, afterEach, beforeAll, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";

import { BuiltinTool, CANDIDATE_TOOLS } from "@agent-harness/agent/tools/BuiltinNames";
import { builtinTools } from "@agent-harness/agent/tools/Builtin";
import type { BuiltinRuntime } from "@agent-harness/agent/tools/Builtin";
import { AiToolCallState } from "@agent-harness/agent/tools/Call";
import { AiToolInvocationSchema, aiToolListOf } from "@agent-harness/agent/tools/Contract";
import { sessionWorkspaces } from "@agent-harness/agent/tools/Workspaces";
import { parseAgentYaml } from "@agent-harness/core";
import { HARNESS_NAME } from "@agent-harness/core/Identity";

const API_SRC = `apps/${HARNESS_NAME}-api/src`;
import { PROCESS_PREFIX } from "../../../scripts/Golden";
import { askAndWait, live, openLiveHost, tempFolder, toolCalls } from "../files/Live";
import type { LiveHost } from "../files/Live";
import { defineManifest } from "../support/Manifest";
import { git as gitIn } from "../projects/Repos";

// G64: an agent edits a core string in its own worktree, boots a candidate from it, sees the new string through `candidate_call` and reads the
// candidate's log. Two parts. Offline (no model, no credentials): the real built-in tools run in the order a model would call them, against a tiny
// git repo and a fake candidate program that serves a string read from a file of the worktree. Live (`LIVE=1`, Haiku): the shipped `core-builder`
// does the same in a temp worktree of this repository. Both assert on structure (tool order, result states, ids), never on model wording.

export const manifest = defineManifest({ id: "G64", tier: "live", cost: "cents", lane: "parallel" });
export const manifests = [manifest] as const;

const SESSION = "cccccccccccccccccccccccccccccccc";
const OLD = "core string before";
const NEW = "core string after the edit";
const STRING_FILE = "core-string.txt";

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

const slashed = (path: string): string => path.replaceAll("\\", "/");

// The fake candidate: prints the `listening` line, answers /healthz with the worktree sha, and any other route with the string the worktree file holds now.
const FAKE = `const [sha, data, stringFile] = process.argv.slice(2);
const { mkdirSync, readFileSync } = require("node:fs");
mkdirSync(data, { recursive: true });
process.stdin.on("data", () => {});
process.stdin.on("end", () => process.exit(0));
const server = Bun.serve({
  port: 0,
  hostname: "127.0.0.1",
  fetch(request) {
    const url = new URL(request.url);
    if (url.pathname === "/healthz") return Response.json({ ok: true, data: { status: "ok", version: "0", build_id: sha + "-dirty" } });
    return Response.json({ ok: true, data: { core_string: readFileSync(stringFile, "utf8").trim() } });
  },
});
console.log(JSON.stringify({ event: "listening", port: server.port, url: "http://127.0.0.1:" + server.port }));`;
const TABLE = { paths: { "/api/v1/harness/core_string": { get: { "x-method": "core.string" } } } };

describe(goldenLabel("G64") + " offline: edit, commit, candidate, call, log", () => {
  const base = tempDir("g64-off");
  const repo = join(base, "repo");
  const liveRoot = join(base, "live");
  const tmpBase = join(base, "tmp");
  let sha = "";
  let rt: BuiltinRuntime | null = null;

  beforeAll(() => {
    mkdirSync(join(repo, API_SRC), { recursive: true });
    mkdirSync(join(repo, "packages/protocol/generated"), { recursive: true });
    writeFileSync(join(repo, `${API_SRC}/Sidecar.ts`), "");
    writeFileSync(join(repo, "packages/protocol/generated/openapi.json"), JSON.stringify(TABLE));
    writeFileSync(join(repo, STRING_FILE), `${OLD}\n`);
    writeFileSync(join(base, "fake.ts"), FAKE);
    const git = (...args: string[]): string => spawnSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", ...args], { cwd: repo, encoding: "utf8" }).stdout.trim();
    git("init", "-q");
    git("add", "-A");
    git("commit", "-q", "-m", "base");
    sha = git("rev-parse", "HEAD");
  });
  afterEach(async () => {
    await rt?.aclose();
    rt = null;
  });

  async function call(tool: string, input: Record<string, unknown>): Promise<{ state: string; text: string }> {
    const outcome = await rt!.invoke(AiToolInvocationSchema.parse({ callId: "c", tool, input, enabled: aiToolListOf([tool]), conversationId: SESSION }));
    return outcome.kind === "completed" ? { state: AiToolCallState.Succeeded, text: outcome.output } : { state: outcome.kind, text: outcome.kind === "failed" ? `${outcome.error.code}: ${outcome.error.message}` : outcome.kind };
  }

  test("the candidate shows the edited string, its log has the listening line, and nothing is left running", async () => {
    const livePort = process.env["AGENT_HARNESS_PORT"];
    rt = builtinTools(sessionWorkspaces({ folder: () => repo, fallback: "unused" }), {
      tools: [BuiltinTool.Bash, BuiltinTool.EditFile, BuiltinTool.LogRead, ...CANDIDATE_TOOLS],
      candidates: { launcher: ({ dataDir }) => `bun "${slashed(join(base, "fake.ts"))}" ${sha} "${slashed(dataDir)}" "${slashed(join(repo, STRING_FILE))}"`, tmpBase, liveRoot, healthTimeoutMs: 15_000, listenTimeoutMs: 15_000 },
    });
    const steps: string[] = [];
    const step = async (tool: string, input: Record<string, unknown>): Promise<{ state: string; text: string }> => {
      steps.push(tool);
      const done = await call(tool, input);
      expect(done.state).toBe(AiToolCallState.Succeeded);
      return done;
    };

    await step(BuiltinTool.EditFile, { path: STRING_FILE, old_text: OLD, new_text: NEW });
    // the candidate answers from the worktree files: the old string is gone before any commit
    expect(readFileSync(join(repo, STRING_FILE), "utf8")).toContain(NEW);
    const committed = await step(BuiltinTool.Bash, { command: "git -c user.name=t -c user.email=t@t commit -qam change && git log --oneline" });
    expect(committed.text).toContain("change");

    const started = JSON.parse((await step(BuiltinTool.CandidateStart, {})).text) as { id: string; dataDir: string; logFile: string; port: number };
    expect(slashed(started.dataDir).startsWith(slashed(tmpBase))).toBe(true);
    expect(started.port).not.toBe(Number(livePort ?? 0));

    const answer = await step(BuiltinTool.CandidateCall, { id: started.id, method: "core.string" });
    expect(answer.text).toContain(NEW);
    expect(answer.text).not.toContain(OLD);

    expect((await step(BuiltinTool.CandidateLogs, { id: started.id, tail: 5 })).text).toContain('"event":"listening"');
    expect((await step(BuiltinTool.LogRead, { path: started.logFile, tail: 5 })).text).toContain('"event":"listening"');

    expect(JSON.parse((await step(BuiltinTool.CandidateStop, { id: started.id })).text)).toMatchObject({ stopped: true, exited: true });
    expect(steps).toEqual([BuiltinTool.EditFile, BuiltinTool.Bash, BuiltinTool.CandidateStart, BuiltinTool.CandidateCall, BuiltinTool.CandidateLogs, BuiltinTool.LogRead, BuiltinTool.CandidateStop]);

    expect(rt.processes.list(SESSION).every((one) => one.state === "exited")).toBe(true);
    expect(existsSync(started.dataDir)).toBe(false);
    expect(existsSync(liveRoot)).toBe(false);
    expect(process.env["AGENT_HARNESS_PORT"]).toBe(livePort);
  }, 60_000);
});

const ROOT = join(import.meta.dir, "..", "..", "..");
const TURN_MS = 240_000;
const PROGRESS_MS = 20_000;

/** Registers the shipped core-builder as the host's catalog would: read from config/agents. */
function registerCoreBuilder(world: LiveHost): void {
  const parsed = parseAgentYaml(readFileSync(join(ROOT, "config", "agents", "core-builder.agent.yaml"), "utf8"));
  if (!parsed.ok) {
    throw new Error(JSON.stringify(parsed.errors));
  }
  world.host.kernel.root.agents.register("core-builder", { definition: parsed.definition, revision: parsed.revision, origin: "shipped", canEdit: false, path: "core-builder.agent.yaml", requires: { skills: [], mcp: [], tools: [] } }, world.host.kernel.root);
}

// Pending gate: runs only with LIVE=1 (Haiku, ambient credentials); never run in light mode.
describe.skipIf(!live)(goldenLabel("G64") + " live: core-builder", () => {
  let world: LiveHost | null = null;
  afterEach(async () => {
    await world?.dispose();
    world = null;
  });

  test("the shipped core-builder edits a file in its temp worktree, boots a candidate and reads it; the live install is untouched", async () => {
    const root = tempDir("g64-live");
    const worktree = join(root, "wt");
    gitIn(ROOT, "worktree", "add", "--detach", worktree, "HEAD");
    const portBefore = process.env["AGENT_HARNESS_PORT"];
    try {
      // A new worktree has no node_modules and the candidate cannot boot without them: the person's setup step, not the model's.
      console.log("G64 installing dependencies in the temp worktree");
      const install = Bun.spawn(["bun", "install", "--frozen-lockfile"], { cwd: worktree, stdout: "ignore", stderr: "ignore" });
      const installTick = setInterval(() => console.log("G64 still installing"), PROGRESS_MS);
      const stuck = setTimeout(() => install.kill(), 200_000);
      const installCode = await install.exited;
      clearInterval(installTick);
      clearTimeout(stuck);
      console.log(`G64 install exit ${installCode}`);
      expect(installCode).toBe(0);
      world = await openLiveHost({ projects: tempFolder(root, "projects"), tools: [BuiltinTool.Bash, BuiltinTool.ListFiles, BuiltinTool.ReadFile, BuiltinTool.EditFile, BuiltinTool.WriteFile, BuiltinTool.LogRead, ...CANDIDATE_TOOLS] });
      const { host, caller } = world;
      registerCoreBuilder(world);
      const made = await host.createProject({ caller, name: `g64 ${crypto.randomUUID().slice(0, 8)}`, repos: [worktree] });
      const sessionId = (await host.createSession({ caller, project: made.project.slug, agentRef: "core-builder" })).session.id;
      // One line per call, so the runner sees activity and a hang shows the call it stopped at.
      const began = Date.now();
      const printed = new Set<string>();
      const ticker = setInterval(() => {
        void toolCalls(world!, sessionId).then((seen) => {
          const secs = Math.round((Date.now() - began) / 1000);
          for (const call of seen) {
            const key = `${call.id}${call.resulted}`;
            if (!printed.has(key)) {
              printed.add(key);
              console.log(`G64 ${secs}s ${call.name} ${call.state} ${call.errorCode ?? ""} ${JSON.stringify(call.args).slice(0, 120)} => ${call.output.slice(0, 300)}`);
            }
          }
          console.log(`G64 ${secs}s working, ${seen.length} tool calls`);
        }).catch(() => undefined);
      }, PROGRESS_MS);
      try {
        await askAndWait(world, sessionId, `In the repo at ${worktree} (your worktree), change the first line of README.md by appending the words " (g64)". Commit it on the current branch. Then call candidate_start, call candidate_call once with the method "health.get" or any method of the API table, read the candidate log with candidate_logs, stop it with candidate_stop and report what you saw. Do not touch any other folder.`, TURN_MS);
      } finally {
        clearInterval(ticker);
      }

      const names = (await toolCalls(world, sessionId)).map((call) => call.name);
      const order = [BuiltinTool.EditFile, BuiltinTool.CandidateStart, BuiltinTool.CandidateCall, BuiltinTool.CandidateLogs, BuiltinTool.CandidateStop];
      let at = -1;
      for (const name of order) {
        const next = names.indexOf(name, at + 1);
        expect(next).toBeGreaterThan(at);
        at = next;
      }
      expect(process.env["AGENT_HARNESS_PORT"]).toBe(portBefore);
      expect(gitIn(ROOT, "status", "--porcelain", "--untracked-files=no")).not.toContain("README.md");
    } finally {
      // `git worktree remove` fails on the installed node_modules on Windows: delete the folder, then drop the registration.
      rmSync(worktree, { recursive: true, force: true, maxRetries: 5, retryDelay: 500 });
      gitIn(ROOT, "worktree", "prune");
    }
  }, TURN_MS + 260_000);
});
