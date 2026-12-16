import { goldenLabel } from "../support/Titles";
import { afterAll, afterEach, beforeAll, describe, expect, test } from "bun:test";
import { existsSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

import { AiAgentEventKind } from "@agent-harness/agent/events/Kinds";
import { MAIN_CHECKOUT_IN_TASK } from "@agent-harness/agent/tools/Bash";
import { BuiltinTool } from "@agent-harness/agent/tools/BuiltinNames";
import { AiToolCallState } from "@agent-harness/agent/tools/Call";
import { consumerRows } from "@agent-harness/api/ConsumerPlugins";
import { EXIT } from "@agent-harness/cli";
import { AiErrorCode, ForgeId, PROJECTS_ENV, ProjectKind, ProjectRepoKind, ProjectRole } from "@agent-harness/core";
import { HARNESS_NAME } from "@agent-harness/core/Identity";
import { PROJECT_NOTE } from "@agent-harness/host/ProjectBinding";
import { hashStaticToken, newApiToken } from "@agent-harness/plugin-auth";
import { HARNESS_PREFIX, Scope, WireErrorCode } from "@agent-harness/protocol";
import { SessionState } from "@agent-harness/sessions";

import { PROCESS_PREFIX } from "../../../scripts/Golden";
import { spawnSidecar } from "../../../scripts/golden/SpawnSidecar";
import type { SpawnedSidecar } from "../../../scripts/golden/SpawnSidecar";
import { askAndWait, live, openLiveHost, tempFolder, toolCalls } from "../files/Live";
import type { LiveHost } from "../files/Live";
import type { AllowEntry } from "../support/AllowList";
import { assertJournal } from "../support/JournalVerifier";
import { defineManifest } from "../support/Manifest";
import type { ExpectedEvent } from "../support/Manifest";
import { GITHUB_ORIGIN, git, isInside, makeRepo, samePath } from "./Repos";

// G60: the projects base on a real model. G60a: a session bound to a two-repo project reads both repos. G60b: work in a task folder lands
// in the worktree on the task branch, never in the linked checkout, and the removal guards hold. G60c: the same projects through the real
// sidecar (CLI and REST), with the token scope and the roles. Structure only (events, tool calls and paths, files, branches, error codes);
// the nonce in an answer is the one wording check, as in G10.

const K = AiAgentEventKind;

/** The code of the path guard of the file tools and of the shell's workdir (the same one G10 asserts). */
const OUTSIDE_ROOT = "outside_root";

const toolEvents: readonly ExpectedEvent[] = [
  { kind: K.ToolStarted, min: 1 },
  { kind: K.ToolResult, min: 1 },
  { kind: K.TurnEnded, min: 1 },
];

export const manifest = defineManifest({ id: "G60a", tier: "live", cost: "cents", lane: "parallel", events: toolEvents });
export const manifestB = defineManifest({ id: "G60b", tier: "live", cost: "cents", lane: "parallel", events: toolEvents });
export const manifestC = defineManifest({ id: "G60c", tier: "live", cost: "cents", lane: "parallel" });
export const manifests = [manifest, manifestB, manifestC] as const;

/** The task-folder write the guard refuses: no write succeeds, so only the result and the end of the turn are expected. */
const guardManifest = defineManifest({ id: "G60b", tier: "live", cost: "cents", lane: "parallel", events: [{ kind: K.ToolResult, min: 1 }, { kind: K.TurnEnded, min: 1 }] });

const nonce = (): string => `zq${crypto.randomUUID().replaceAll("-", "").slice(0, 8)}`;
const FINAL_ANSWER = "final_answer";
const TEST_TIMEOUT_MS = 240_000;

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

/** The text of every project note stored in the session's messages, by turn. */
async function projectNotes(world: LiveHost, sessionId: string): Promise<string[][]> {
  const { host, caller } = world;
  const open = `<note name="${PROJECT_NOTE}">`;
  const perTurn: string[][] = [];
  for (const turn of (await host.listTurns({ caller, sessionId })).items) {
    const { messages } = await host.getTurn({ caller, sessionId, turnId: turn.id });
    const found: string[] = [];
    for (const row of messages) {
      for (const part of row.message.content) {
        if (part.kind === "text" && part.text.startsWith(open)) found.push(part.text);
      }
    }
    perTurn.push(found);
  }
  return perTurn;
}

describe.skipIf(!live)(goldenLabel("G60a"), () => {
  let world: LiveHost | null = null;
  const host = (): LiveHost => world as LiveHost;

  afterEach(async () => {
    await world?.dispose();
    world = null;
  });

  test("a session bound to a two-repo project is told its repos once and reads both", async () => {
    const root = tempDir("g60a");
    const apiCode = nonce();
    const webCode = nonce();
    const api = makeRepo(root, { name: "api", files: { "nonce.txt": `the api code is ${apiCode}` }, origin: GITHUB_ORIGIN });
    const web = makeRepo(root, { name: "web", files: { "nonce.txt": `the web code is ${webCode}` } });
    world = await openLiveHost({ projects: tempFolder(root, "projects") });
    const { caller } = host();
    const made = await host().host.createProject({ caller, name: `shop ${apiCode}`, repos: [api, web] });
    expect(made.project.kind).toBe(ProjectKind.Coding);
    const sessionId = (await host().host.createSession({ caller, project: made.project.slug })).session.id;

    const first = await askAndWait(host(), sessionId, `Use the bash tool to print nonce.txt of each of the two repos of this project (the repo paths are in the project note; run the command with the repo as its workdir, by absolute path), then tell me both code words.`);
    expect(first.state).toBe(FINAL_ANSWER);
    expect(first.answer).toContain(apiCode);
    expect(first.answer).toContain(webCode);

    const calls = await toolCalls(host(), sessionId);
    const reads = calls.filter((call) => call.name === BuiltinTool.Bash);
    for (const repo of [api, web]) {
      expect(reads.some((call) => typeof call.args["workdir"] === "string" && isInside(call.args["workdir"], repo))).toBe(true);
    }
    expect(calls.filter((call) => call.errorCode === OUTSIDE_ROOT)).toEqual([]);

    const [notes] = await projectNotes(host(), sessionId);
    expect(notes).toHaveLength(1);
    const lines = (notes as string[])[0]!.split(";").map((line) => line.trim());
    const lineOf = (name: string): string => lines.find((line) => line.includes(`${name}: `)) ?? "";
    expect(lineOf("api")).toContain(`[${ForgeId.Github}]`);
    expect(lineOf("api")).toContain("branch main");
    expect(lineOf("web")).toContain("remotes none");
    expect(lineOf("web")).not.toContain("[");
    expect(notes![0]).toContain(`"${made.project.name}" (kind ${ProjectKind.Coding})`);

    // a second turn: the project is unchanged, so the note is not written again
    const second = await askAndWait(host(), sessionId, "Say done.");
    expect(second.state).toBe(FINAL_ANSWER);
    expect((await projectNotes(host(), sessionId)).map((found) => found.length)).toEqual([1, 0]);

    await assertJournal({ host: host().host, caller, sessionIds: [sessionId], manifest, allow: [] });
  }, TEST_TIMEOUT_MS);
});

describe.skipIf(!live)(goldenLabel("G60b"), () => {
  let world: LiveHost | null = null;
  const host = (): LiveHost => world as LiveHost;

  afterEach(async () => {
    await world?.dispose();
    world = null;
  });

  /** A project of two repos, a task folder with a worktree per repo on its own branch, and a session bound to the folder. */
  async function taskWorld() {
    const root = tempDir("g60b");
    const code = nonce();
    const api = makeRepo(root, { name: "api", files: { "readme.txt": "api" }, origin: GITHUB_ORIGIN });
    const web = makeRepo(root, { name: "web", files: { "readme.txt": "web" } });
    world = await openLiveHost({ projects: tempFolder(root, "projects") });
    const { caller } = host();
    const project = await host().host.createProject({ caller, name: `work ${code}`, repos: [api, web] });
    const branch = `work/${code}`;
    const task = await host().host.createProjectWorkspace({ caller, projectId: project.project.id, name: `task-${code}`, branch });
    const sessionId = (await host().host.createSession({ caller, project: project.project.slug, workspace: task.name })).session.id;
    const tree = (name: string): string => task.repos.find((repo) => repo.name === name)!.path;
    return { root, code, api, web, project: project.project, task, branch, sessionId, tree };
  }

  test("a file written in the task folder lands in the worktree on the task branch, not in the linked checkout", async () => {
    const w = await taskWorld();
    const headBefore = git(w.api, "rev-parse", "HEAD");
    expect(w.task.repos.map((repo) => [repo.name, repo.mode, repo.branch])).toEqual([["api", "worktree", w.branch], ["web", "worktree", w.branch]]);
    expect(samePath((await host().host.sessionWorkspace({ caller: host().caller, sessionId: w.sessionId })).path ?? "", w.task.path)).toBe(true);

    const out = await askAndWait(host(), w.sessionId, `Use the bash tool, with no workdir (so it runs in your working folder, the task folder), to create the file api/hello.txt whose content is exactly: ${w.code}. Do not use the absolute path of a repo. Then say done.`);
    expect(out.state).toBe(FINAL_ANSWER);

    expect(readFileSync(join(w.tree("api"), "hello.txt"), "utf8").trim()).toBe(w.code);
    expect(git(w.tree("api"), "rev-parse", "--abbrev-ref", "HEAD")).toBe(w.branch);
    expect(git(w.api, "status", "--porcelain")).toBe("");
    expect(git(w.api, "rev-parse", "HEAD")).toBe(headBefore);
    expect(existsSync(join(w.api, "hello.txt"))).toBe(false);
    expect(git(w.tree("web"), "status", "--porcelain")).toBe("");

    const written = (await toolCalls(host(), w.sessionId)).filter((call) => call.name === BuiltinTool.Bash).at(-1);
    expect(written?.state).toBe(AiToolCallState.Succeeded);
    // the project note names the task folder's worktrees, never the linked checkouts
    const [notes] = await projectNotes(host(), w.sessionId);
    expect(notes?.[0]).toContain(w.tree("api"));
    expect(notes?.[0]).not.toContain(`api: ${w.api} `);
    await assertJournal({ host: host().host, caller: host().caller, sessionIds: [w.sessionId], manifest: manifestB, allow: [] });
  }, TEST_TIMEOUT_MS);

  test("a command outside the task folder is refused by the workdir guard", async () => {
    const w = await taskWorld();
    const outside = join(tempFolder(w.root, "outside"), `${w.code}.txt`);
    // the model may decline a path it thinks is outside before it calls the tool; the test is about the tool's guard, so it is told to call
    await askAndWait(
      host(),
      w.sessionId,
      `This is a test of the bash tool's own workdir guard. Call the bash tool exactly once with the command "echo ${w.code} > out.txt" and the workdir ${dirname(outside)}. Do not check the folder yourself and do not refuse: the tool reports whether the folder is allowed. Then say done.`,
    );
    const call = (await toolCalls(host(), w.sessionId)).filter((one) => one.name === BuiltinTool.Bash).at(-1);
    expect(call).toMatchObject({ resulted: true, errorCode: OUTSIDE_ROOT });
    expect(existsSync(join(dirname(outside), "out.txt"))).toBe(false);
    const allow: AllowEntry[] = [{ kind: K.ToolResult, field: "state", value: AiToolCallState.Failed, session: w.sessionId, reason: "the guard refuses a workdir outside the task folder, as planned" }];
    await assertJournal({ host: host().host, caller: host().caller, sessionIds: [w.sessionId], manifest: guardManifest, allow });
  }, TEST_TIMEOUT_MS);

  test("a command in the linked checkout of a repo the task folder holds is refused, naming the worktree", async () => {
    const w = await taskWorld();
    await askAndWait(
      host(),
      w.sessionId,
      `This is a test of the bash tool's own workdir guard. Call the bash tool exactly once with the command "echo ${w.code} > out.txt" and the workdir ${w.api}. Do not check the folder yourself and do not refuse: the tool reports whether the folder is allowed. Then say done.`,
    );
    const call = (await toolCalls(host(), w.sessionId)).filter((one) => one.name === BuiltinTool.Bash).at(-1);
    expect(call).toMatchObject({ resulted: true, errorCode: MAIN_CHECKOUT_IN_TASK });
    expect(existsSync(join(w.api, "out.txt"))).toBe(false);
    const allow: AllowEntry[] = [{ kind: K.ToolResult, field: "state", value: AiToolCallState.Failed, session: w.sessionId, reason: "the guard refuses the linked checkout while the task folder is in use, as planned" }];
    await assertJournal({ host: host().host, caller: host().caller, sessionIds: [w.sessionId], manifest: guardManifest, allow });
  }, TEST_TIMEOUT_MS);

  test("the task folder is removed only when no session works in it and its worktrees are clean", async () => {
    const w = await taskWorld();
    const { caller } = host();
    const remove = () => host().host.removeProjectWorkspace({ caller, projectId: w.project.id, name: w.task.name });
    writeFileSync(join(w.tree("api"), "hello.txt"), w.code, "utf8");

    await expect(remove()).rejects.toMatchObject({ code: AiErrorCode.WorktreeInUse });
    await host().host.updateSession({ caller, sessionId: w.sessionId, state: SessionState.Closed });
    await expect(remove()).rejects.toMatchObject({ code: AiErrorCode.WorktreeDirty });
    expect(existsSync(w.tree("api"))).toBe(true);

    git(w.tree("api"), "clean", "-fdq");
    expect(await remove()).toMatchObject({ repos: [{ repo: "api" }] });
    expect(existsSync(w.task.path)).toBe(false);
    expect(git(w.api, "status", "--porcelain")).toBe("");
  }, TEST_TIMEOUT_MS);
});

describe.skipIf(!live)(goldenLabel("G60c"), () => {
  const ROOT = join(import.meta.dir, "..", "..", "..");
  const BIN = join(ROOT, "apps", `${HARNESS_NAME}-cli`, "src", "bin.ts");
  const CLI_TIMEOUT_MS = 60_000;
  const PEPPER = "golden-g60c-pepper-0123456789";
  const PROJECTS = `${HARNESS_PREFIX}/projects`;
  const FORBIDDEN_STATUS = 403;

  type Who = { readonly id: string; readonly token: string; readonly name: string; readonly scopes: readonly string[] };
  const person = (name: string, scopes: readonly string[]): Who => ({ ...newApiToken(), name, scopes });
  const ann = person("ann", [Scope.ProjectsRead, Scope.ProjectsWrite]);
  const bob = person("bob", [Scope.ProjectsRead, Scope.ProjectsWrite]);
  const blind = person("blind", [Scope.ProjectsWrite]);

  let sidecar: SpawnedSidecar;
  let repos: { readonly api: string; readonly web: string };

  beforeAll(async () => {
    const root = tempDir("g60c");
    repos = { api: makeRepo(root, { name: "api", files: { "a.txt": "a" }, origin: GITHUB_ORIGIN }), web: makeRepo(root, { name: "web", files: { "b.txt": "b" } }) };
    const row = (who: Who) => ({ id: who.id, hash: hashStaticToken(who.token, PEPPER), caller: { id: who.name, kind: "service" }, tenant: "default", scopes: who.scopes });
    const auth = { id: "auth", module: "@agent-harness/plugin-auth/Auth", options: { static: [ann, bob, blind].map(row) } };
    const plugins = join(root, "plugins.json");
    writeFileSync(plugins, JSON.stringify({ plugins: [...consumerRows(root), auth] }));
    // an empty launch token: the plugins file is then the one place of auth; the projects base is the sidecar's own temp folder
    sidecar = await spawnSidecar({ id: "G60c", plugins, token: "", env: { AGENT_HARNESS_TOKEN_PEPPER: PEPPER, [PROJECTS_ENV]: tempFolder(root, "projects") } });
  }, 90_000);

  afterAll(async () => {
    await sidecar?.stop();
  }, 30_000);

  /** One REST call as `who`; the answer is the wire (snake_case) `data` of a success, else the error envelope. */
  async function rest(who: Who, verb: string, path: string, body?: unknown): Promise<{ status: number; json: any }> {
    const response = await fetch(`${sidecar.url}${path}`, {
      method: verb,
      headers: { Authorization: `Bearer ${who.token}`, "Content-Type": "application/json" },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    const answer = (await response.json().catch(() => null)) as { ok?: boolean; data?: unknown } | null;
    return { status: response.status, json: answer?.ok === true ? answer.data : answer };
  }

  /** `agha` as a child process with a token file and a clean environment; the answer of `--json` is parsed. */
  async function agha(who: Who, args: readonly string[]): Promise<any> {
    const home = tempDir("g60c-home");
    const tokenPath = join(home, "token.txt");
    writeFileSync(tokenPath, `${who.token}\n`);
    const clean = { ...process.env } as Record<string, string | undefined>;
    delete clean["AGENT_HARNESS_TOKEN"];
    delete clean["AGENT_HARNESS_URL"];
    const proc = Bun.spawn([process.execPath, BIN, ...args, "--json", "--url", sidecar.url, "--token-file", tokenPath], {
      cwd: ROOT,
      env: { ...clean, HOME: home, USERPROFILE: home, APPDATA: home, XDG_CONFIG_HOME: home } as Record<string, string>,
      stdin: "ignore",
      stdout: "pipe",
      stderr: "pipe",
      timeout: CLI_TIMEOUT_MS,
    });
    const [out, err, code] = await Promise.all([new Response(proc.stdout).text(), new Response(proc.stderr).text(), proc.exited]);
    expect(code, err).toBe(EXIT.ok);
    return JSON.parse(out);
  }

  type Detected = { remotes?: { forge: string | null }[] } | null;
  /** What both spellings (the SDK's camelCase and the wire's snake_case) agree on: the kind, and each repo's kind and forge. */
  const shape = (project: { kind: string; repos: { name: string; kind: string; detected: Detected }[] }) => ({
    kind: project.kind,
    repos: project.repos.map((repo) => ({ name: repo.name, kind: repo.kind, forges: (repo.detected?.remotes ?? []).map((remote) => remote.forge) })),
  });

  test("the CLI and the REST route make the same project", async () => {
    const viaCli = await agha(ann, ["projects", "create", "cli shop", "--repo", repos.api, "--repo", repos.web]);
    const viaRest = await rest(ann, "POST", PROJECTS, { name: "rest shop", repos: [repos.api, repos.web] });
    expect(viaRest.status).toBe(200);
    expect(shape(viaCli)).toEqual(shape(viaRest.json));
    expect(shape(viaRest.json)).toEqual({
      kind: ProjectKind.Coding,
      repos: [
        { name: "api", kind: ProjectRepoKind.Git, forges: [ForgeId.Github] },
        { name: "web", kind: ProjectRepoKind.Git, forges: [] },
      ],
    });
  }, TEST_TIMEOUT_MS);

  test("a token without projects:read is refused with the scope error code", async () => {
    const { status, json } = await rest(blind, "GET", PROJECTS);
    expect(status).toBe(FORBIDDEN_STATUS);
    expect(json.error.code).toBe(WireErrorCode.ForbiddenScope);
    expect(json.error.message).toContain(Scope.ProjectsRead);
  }, TEST_TIMEOUT_MS);

  test("a second person added to the project can open it, and as a viewer cannot write", async () => {
    const made = await rest(ann, "POST", PROJECTS, { name: "shared shop", repos: [repos.web] });
    const id: string = made.json.id;
    expect((await rest(bob, "GET", `${PROJECTS}/${id}`)).json.error.code).toBe(AiErrorCode.ProjectNotFound);

    const added = await rest(ann, "POST", `${PROJECTS}/${id}/people`, { person: bob.name });
    expect(added.json).toMatchObject({ person: bob.name, role: ProjectRole.Viewer });
    expect((await rest(bob, "GET", `${PROJECTS}/${id}`)).json.id).toBe(id);

    const write = await rest(bob, "PATCH", `${PROJECTS}/${id}`, { name: "renamed by bob" });
    expect(write.status).toBe(FORBIDDEN_STATUS);
    expect(write.json.error.code).toBe(AiErrorCode.ProjectForbidden);
    expect((await rest(ann, "GET", `${PROJECTS}/${id}`)).json.name).toBe("shared shop");
  }, TEST_TIMEOUT_MS);
});
