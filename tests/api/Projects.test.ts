import { afterAll, beforeAll, describe, expect, setDefaultTimeout, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { HARNESS_PREFIX } from "@agent-harness/protocol";
import { DEFAULT_PROJECT_AGENT, parseAgentYaml } from "@agent-harness/core";
import { runGit } from "@agent-harness/plugin-projects";
import { createClient } from "@agent-harness/client-sdk";

import { call, cleanup, startServer } from "./Support";
import type { Running } from "./Support";

setDefaultTimeout(60_000);


const P = `${HARNESS_PREFIX}/projects`;
const temp = mkdtempSync(join(tmpdir(), "api-prj-"));
let running: Running;

function gitRepo(name: string): string {
  const path = join(temp, name);
  mkdirSync(path, { recursive: true });
  runGit(["init", "-q", "-b", "main"], path);
  runGit(["-c", "user.name=t", "-c", "user.email=t@t", "commit", "-q", "--allow-empty", "-m", "first"], path);
  return path;
}

beforeAll(async () => {
  running = await startServer({ projects: join(temp, "projects") });
});
afterAll(async () => {
  await cleanup();
  rmSync(temp, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
});

describe("a project over REST", () => {
  test("Orchestrator ensure has a real, scoped, idempotent REST result", async () => {
    const parsed = parseAgentYaml("version: 1\nagent: orchestrator\ndescription: Coordinates\ninstructions: Coordinate\n");
    if (!parsed.ok) throw new Error(JSON.stringify(parsed.errors));
    running.host.kernel.root.agents.register(DEFAULT_PROJECT_AGENT, { definition: parsed.definition, revision: parsed.revision, origin: "user", canEdit: true, path: "orchestrator.agent.yaml", requires: { skills: [], mcp: [], tools: [] } }, running.host.kernel.root);
    const project = (await call(running, "POST", P, { body: { name: "Bootstrap" } })).json.data;
    const path = `${P}/${project.id}/orchestrator`;
    const first = await call(running, "POST", path, { body: {} });
    expect(first.status).toBe(200);
    expect(first.json.data).toMatchObject({ created: true, session: { title: "Orchestrator", state: "active" } });
    const second = await call(running, "POST", path, { body: {} });
    expect(second.json.data).toMatchObject({ created: false, session: { id: first.json.data.session.id } });
    expect((await call(running, "GET", `${HARNESS_PREFIX}/sessions/${first.json.data.session.id}/project`)).json.data.project.id).toBe(project.id);
    expect((await call(running, "POST", path, { token: "agha_reader_secret", body: {} })).status).toBe(403);
    await call(running, "DELETE", `${P}/${project.id}`);
  });
  test("create with a repo, get, list, add a repo, update, remove", async () => {
    const created = await call(running, "POST", P, { body: { name: "Shop", repos: [gitRepo("shop-web")] } });
    expect(created.status).toBe(200);
    const project = created.json.data;
    expect(project).toMatchObject({ slug: "shop", kind: "coding", owner_id: "ann", root_path: join(temp, "projects", "shop") });
    expect(project.repos[0]).toMatchObject({ name: "shop-web", source: "linked", kind: "git", position: 0, detected: { branch: "main", remotes: [] } });

    expect((await call(running, "GET", `${P}/${project.id}`)).json.data.repos).toHaveLength(1);
    expect((await call(running, "GET", P)).json.data).toMatchObject({ items: [{ id: project.id }], next_cursor: null });

    const added = await call(running, "POST", `${P}/${project.id}/repos`, { body: { path: gitRepo("shop-api"), name: "api" } });
    expect(added.json.data).toMatchObject({ name: "api", project_id: project.id });
    expect((await call(running, "GET", `${P}/shop/repos`)).json.data.items.map((repo: { name: string }) => repo.name)).toEqual(["shop-web", "api"]);
    expect((await call(running, "POST", `${P}/${project.id}/repos/api/redetect`)).json.data.kind).toBe("git");
    expect((await call(running, "DELETE", `${P}/${project.id}/repos/api`)).json).toEqual({ ok: true, data: {} });

    const renamed = await call(running, "PATCH", `${P}/${project.id}`, { body: { name: "Shop 2" } });
    expect(renamed.json.data).toMatchObject({ name: "Shop 2", slug: "shop" });

    expect((await call(running, "DELETE", `${P}/${project.id}`)).json).toEqual({ ok: true, data: {} });
    expect(existsSync(project.root_path)).toBe(false);
    expect((await call(running, "GET", P)).json.data.items).toEqual([]);
  });

  test("repo inspection maps the SDK result and does not add a repo", async () => {
    const path = gitRepo("inspect-sdk");
    const { json } = await call(running, "POST", P, { body: { name: "Inspect SDK" } });
    const client = createClient({ baseUrl: running.url, token: "agha_ann_secret" });
    const inspection = await client.projects.repos.inspect({ projectId: json.data.id, path });
    const denied = await call(running, "POST", `${P}/${json.data.id}/repos/inspect`, { token: "agha_reader_secret", body: { path } });
    expect({ status: denied.status, code: denied.json.error.code }).toEqual({ status: 403, code: "forbidden_scope" });
    expect(inspection).toEqual({ path, kind: "git", name: "inspect-sdk", gitRoot: path, branch: "main", alreadyLinked: false });
    expect((await client.projects.repos.list({ projectId: json.data.id })).items).toEqual([]);
    await client.projects.repos.add({ projectId: json.data.id, path });
    expect(await client.projects.repos.inspect({ projectId: json.data.id, path })).toMatchObject({ alreadyLinked: true, path });
    await call(running, "DELETE", `${P}/${json.data.id}`);
    await client.close();
  });

  test("an update over a stale expected_updated_at is 409 project_conflict", async () => {
    const { json } = await call(running, "POST", P, { body: { name: "Stale" } });
    const id = json.data.id;
    await call(running, "PATCH", `${P}/${id}`, { body: { name: "Fresh" } });
    const stale = await call(running, "PATCH", `${P}/${id}`, { body: { name: "Lost", expected_updated_at: json.data.updated_at } });
    expect({ status: stale.status, code: stale.json.error.code }).toEqual({ status: 409, code: "project_conflict" });
  });

  test("a session reader can load the checkout's commit history over REST", async () => {
    const { json } = await call(running, "POST", P, { body: { name: "Git History", repos: [gitRepo("history-repo")] } });
    const session = await call(running, "POST", `${HARNESS_PREFIX}/sessions`, { body: { project: json.data.id } });
    const history = await call(running, "GET", `${HARNESS_PREFIX}/sessions/${session.json.data.session.id}/branches/history`, { token: "agha_reader_secret" });
    expect(history.status).toBe(200);
    expect(history.json.data).toMatchObject({ repos: [{ branch: "main", commits: [{ subject: "first", parent_ids: [] }] }] });
  });

  test("a project reader can load the project root's commit history over REST", async () => {
    const { json } = await call(running, "POST", P, { body: { name: "Project History", repos: [gitRepo("project-history-repo")] } });
    const history = await call(running, "GET", `${P}/${json.data.id}/branches/history`);
    expect(history.status).toBe(200);
    expect(history.json.data).toMatchObject({ repos: [{ branch: "main", commits: [{ subject: "first", parent_ids: [] }] }] });
  });

  const refusals: readonly (readonly [label: string, verb: string, path: string, body: unknown, token: string, status: number, code: string])[] = [
    ["a project that is not there", "GET", `${P}/nope`, undefined, "agha_ann_secret", 404, "project_not_found"],
    ["a path that is not absolute", "POST", `${P}/add`, { path: "relative/folder" }, "agha_ann_secret", 422, "project_path_invalid"],
    ["a token without projects:read", "GET", P, undefined, "agha_reader_secret", 403, "forbidden_scope"],
    ["a token without projects:write", "POST", P, { name: "x" }, "agha_reader_secret", 403, "forbidden_scope"],
  ];
  test.each(refusals)("%s", async (_label, verb, path, body, token, status, code) => {
    const { json, status: got } = await call(running, verb, path, { token, ...(body === undefined ? {} : { body }) });
    expect({ status: got, code: json.error.code }).toEqual({ status, code });
  });

  test("another person does not see the project", async () => {
    const { json } = await call(running, "POST", P, { body: { name: "Private" } });
    const seen = await call(running, "GET", `${P}/${json.data.id}`, { token: "agha_bob_secret" });
    expect({ status: seen.status, code: seen.json.error.code }).toEqual({ status: 404, code: "project_not_found" });
    expect((await call(running, "GET", P, { token: "agha_bob_secret" })).json.data.items).toEqual([]);
  });
});

describe("task folders over REST", () => {
  test("create, list, a dirty remove is 409 worktree_dirty, a forced remove goes", async () => {
    const project = (await call(running, "POST", P, { body: { name: "Tasks", repos: [gitRepo("tasks-api")] } })).json.data;
    const W = `${P}/${project.id}/workspaces`;
    const made = await call(running, "POST", W, { body: { name: "fix-login", branch: "fix-login" } });
    expect(made.status).toBe(200);
    expect(made.json.data).toMatchObject({ name: "fix-login", repos: [{ name: "tasks-api", kind: "git", mode: "worktree", branch: "fix-login", created: true, setup: { state: "none", command: null, hash: null } }] });

    writeFileSync(join(made.json.data.repos[0].path, "scratch.txt"), "x");
    const listed = await call(running, "GET", W);
    expect(listed.json.data).toMatchObject({ items: [{ name: "fix-login", dirty: true, sessions: [], repos: [{ name: "tasks-api", dirty: true }] }], next_cursor: null });

    const refused = await call(running, "DELETE", `${W}/fix-login`);
    expect({ status: refused.status, code: refused.json.error.code }).toEqual({ status: 409, code: "worktree_dirty" });
    expect((await call(running, "DELETE", `${W}/fix-login?force=true`)).json).toEqual({ ok: true, data: { repos: [{ repo: "tasks-api", branch: { name: "fix-login", deleted: true } }] } });
    expect((await call(running, "GET", W)).json.data.items).toEqual([]);
  });

  test("a token without projects:write cannot make one", async () => {
    const { status, json } = await call(running, "POST", `${P}/nope/workspaces`, { token: "agha_reader_secret", body: { name: "x" } });
    expect({ status, code: json.error.code }).toEqual({ status: 403, code: "forbidden_scope" });
  });
});
