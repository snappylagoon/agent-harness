import { afterEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

import { AiCallerSchema, AiErrorCode, LineageKind, LineageOrigin, newId, parseAgentYaml } from "@agent-harness/core";
import { runGit } from "@agent-harness/plugin-projects";
import { DEFAULT_PROJECT_AGENT, catalogDelegates, createHost } from "@agent-harness/host";
import type { IHost } from "@agent-harness/host";
import { ProjectBindings, projectNote } from "@agent-harness/host/ProjectBinding";
import type { SessionBinding } from "@agent-harness/host/ProjectBinding";
import { ProjectKind } from "@agent-harness/core";
import { quietChat } from "./QuietChat";


const ann = AiCallerSchema.parse({ id: "ann" });
const dirs: string[] = [];
const hosts: IHost[] = [];

const AGENTS = {
  [DEFAULT_PROJECT_AGENT]: readFileSync(new URL("../../config/agents/assistant.agent.yaml", import.meta.url), "utf8"),
  orchestrator: "version: 1\nagent: orchestrator\ndescription: Leads\ninstructions: LEAD\ndelegates: [explorer, builder, reviewer]\n",
  explorer: "version: 1\nagent: explorer\ndescription: Explores\ninstructions: EXPLORE\n",
  builder: "version: 1\nagent: builder\ndescription: Builds\ninstructions: BUILD\n",
  reviewer: "version: 1\nagent: reviewer\ndescription: Reviews\ninstructions: REVIEW\n",
  other: "version: 1\nagent: other\ndescription: Other\ninstructions: OTHER\n",
};

async function open(agents: readonly string[] = Object.keys(AGENTS)): Promise<IHost> {
  const dir = mkdtempSync(join(tmpdir(), "host-prj-chat-"));
  dirs.push(dir);
  const host = await createHost({
    plugins: [
      { id: "storage", module: "@agent-harness/plugin-storage/Storage", options: { url: `libsql:${dir.replaceAll("\\", "/")}/host.db` } },
      { id: "fake", module: "@agent-harness/plugin-providers/Fake", options: { replies: ["ok"] } },
      { id: "own", module: "@agent-harness/plugin-harnesses/AgentHarness" },
      { id: "router", module: "@agent-harness/plugin-harnesses/Router" },
    ] as never,
    projects: join(dir, "projects"),
    workspaceFolders: join(dir, "state", "workspace-folders.json"),
    agent: { model: "fake:scripted" },
    embedding: "none",
    loops: { embedding: false, files: false, recovery: false, turns: false } as never,
  });
  hosts.push(host);
  await quietChat(host);
  const root = host.kernel.root;
  root.skills.register("agha", { description: "Find the right skill.", render: () => "Start with the user goal." }, root);
  for (const id of agents) {
    const parsed = parseAgentYaml(AGENTS[id as keyof typeof AGENTS]);
    if (!parsed.ok) {
      throw new Error(JSON.stringify(parsed.errors));
    }
    host.kernel.root.agents.register(id, { definition: parsed.definition, revision: parsed.revision, origin: "user", canEdit: true, path: `${id}.agent.yaml`, requires: { skills: [], mcp: [], tools: [] } }, host.kernel.root);
  }
  return host;
}

afterEach(async () => {
  await Promise.all(hosts.splice(0).map((host) => host.dispose()));
  for (const dir of dirs.splice(0)) {
    try {
      rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
    } catch {
    }
  }
});

const projectOf = async (host: IHost): Promise<string> => (await host.createProject({ caller: ann, name: "Shop" })).project.id;

describe("project workspace Orchestrator initialization", () => {
  test("a legacy project lead keeps its binding when the new default is available", async () => {
    const host = await open();
    const projectId = await projectOf(host);
    const { session } = await host.createSession({ caller: ann, project: projectId, agent: "orchestrator" });
    const result = await host.ensureProjectOrchestrator({ caller: ann, projectId });
    expect(result.session.id).toBe(session.id);
    expect((await host.getSessionAgent({ caller: ann, sessionId: session.id })).binding?.agentId).toBe("orchestrator");
  });

  test("a saved Agha binding opens as Assistant without starting a second project chat", async () => {
    const host = await open();
    const projectId = await projectOf(host);
    const { session } = await host.createSession({ caller: ann, project: projectId });
    const { binding } = await host.getSessionAgent({ caller: ann, sessionId: session.id });
    await host.withEnv(async ({ uow, clock }) => {
      await uow.sessionAgents.end(binding!.id, clock.now());
      await uow.sessionAgents.add({
        ...binding!, id: newId(), agentId: "agha",
        definitionSnapshot: {
          ...binding!.definitionSnapshot,
          definition: { ...binding!.definitionSnapshot.definition, agent: "agha" },
        },
      });
    });
    expect(await host.ensureProjectOrchestrator({ caller: ann, projectId })).toMatchObject({ created: false, session: { id: session.id } });
    const active = await host.getSessionAgent({ caller: ann, sessionId: session.id });
    expect(active.binding).toMatchObject({ agentId: DEFAULT_PROJECT_AGENT, definitionSnapshot: { definition: { agent: "agha" } } });
    expect((await host.generate({ caller: ann, sessionId: session.id, message: "Continue the project chat." })).response.status).toBe("completed");
  });

  test("concurrent requests commit one real project-bound session with no turns", async () => {
    const host = await open();
    const projectId = await projectOf(host);
    const results = await Promise.all(Array.from({ length: 8 }, () => host.ensureProjectOrchestrator({ caller: ann, projectId })));
    expect(new Set(results.map((result) => result.session.id)).size).toBe(1);
    expect(results.filter((result) => result.created)).toHaveLength(1);
    const sessionId = results[0]!.session.id;
    expect((await host.getSessionProject({ caller: ann, sessionId })).project?.id).toBe(projectId);
    expect((await host.getSessionAgent({ caller: ann, sessionId })).binding?.agentId).toBe(DEFAULT_PROJECT_AGENT);
    expect((await host.getSession({ caller: ann, sessionId })).turnCount).toBe(0);
    expect((await host.listSessions({ caller: ann, projectId })).items).toHaveLength(1);
  });
  test("reuses an existing renamed Orchestrator and preserves its timeline", async () => {
    const host = await open();
    const projectId = await projectOf(host);
    const existing = await host.createSession({ caller: ann, project: projectId, title: "My coordination draft" });
    const result = await host.ensureProjectOrchestrator({ caller: ann, projectId });
    expect(result).toMatchObject({ created: false, session: { id: existing.session.id, title: "My coordination draft", activeTimelineId: existing.timeline.id } });
  });
  test.each(["missing agent", "missing project", "denied caller"])("%s leaves no session behind", async (reason) => {
    const host = await open(reason === "missing agent" ? ["other"] : undefined);
    const projectId = reason === "missing project" ? "absent" : await projectOf(host);
    const caller = reason === "denied caller" ? AiCallerSchema.parse({ id: "someone-else" }) : ann;
    await expect(host.ensureProjectOrchestrator({ caller, projectId })).rejects.toMatchObject({ code: reason === "missing agent" ? "agent_not_found" : "project_not_found" });
    expect((await host.listSessions({ caller: ann })).items).toHaveLength(0);
  });
  test("ignores delegate and other-project sessions, and a deleted project cannot initialize", async () => {
    const host = await open();
    const projectId = await projectOf(host);
    const otherId = await projectOf(host);
    await host.createSession({ caller: ann, project: projectId, agent: "other" });
    const other = await host.ensureProjectOrchestrator({ caller: ann, projectId: otherId });
    const own = await host.ensureProjectOrchestrator({ caller: ann, projectId });
    expect(own.session.id).not.toBe(other.session.id);
    await host.removeProject({ caller: ann, projectId });
    await expect(host.ensureProjectOrchestrator({ caller: ann, projectId })).rejects.toMatchObject({ code: "project_not_found" });
  });
  test("a reconfigured keyed session is never rebound or duplicated", async () => {
    const host = await open();
    const projectId = await projectOf(host);
    const first = await host.ensureProjectOrchestrator({ caller: ann, projectId });
    await host.bindSessionAgent({ caller: ann, sessionId: first.session.id, agentId: "other" });
    await expect(host.ensureProjectOrchestrator({ caller: ann, projectId })).rejects.toMatchObject({ code: "project_conflict" });
    expect((await host.listSessions({ caller: ann, projectId })).items).toHaveLength(1);
    expect((await host.getSessionAgent({ caller: ann, sessionId: first.session.id })).binding?.agentId).toBe("other");
  });
  test("initialization and project deletion settle in order without an orphan binding", async () => {
    const host = await open();
    const projectId = await projectOf(host);
    const initial = host.ensureProjectOrchestrator({ caller: ann, projectId });
    const deletion = host.removeProject({ caller: ann, projectId });
    const made = await initial;
    await deletion;
    expect((await host.getSessionProject({ caller: ann, sessionId: made.session.id })).project).toBeNull();
    await expect(host.ensureProjectOrchestrator({ caller: ann, projectId })).rejects.toMatchObject({ code: "project_not_found" });
  });
  test("a deleted default session can initialize again without reviving the deleted identity", async () => {
    const host = await open();
    const projectId = await projectOf(host);
    const first = await host.ensureProjectOrchestrator({ caller: ann, projectId });
    await host.deleteSession({ caller: ann, sessionId: first.session.id });
    const next = await host.ensureProjectOrchestrator({ caller: ann, projectId });
    expect(next.created).toBe(true);
    expect(next.session.id).not.toBe(first.session.id);
    expect((await host.listSessions({ caller: ann, projectId })).items).toHaveLength(1);
  });
});

async function offered(host: IHost, sessionId: string): Promise<string[]> {
  const binding = (host.kernel.root.providers.get("fake") as unknown as { factory(): { requests: { tools?: { function: { name: string } }[] }[] } }).factory();
  const before = binding.requests.length;
  const out = await host.startTurn({ caller: ann, sessionId, message: "go" });
  const stop = Date.now() + 20_000;
  for (;;) {
    const got = await host.getTurn({ caller: ann, sessionId, turnId: out.turn!.id });
    if (!["pending", "running"].includes(got.turn.state)) {
      return (binding.requests.slice(before).at(-1)?.tools ?? []).map((tool) => tool.function.name).filter((name) => name.startsWith("agent_")).sort();
    }
    if (Date.now() > stop) {
      throw new Error("STALE: the turn did not end");
    }
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
}

describe("the agent of a chat made in a project", () => {
  test.each([
    ["a project and no agent: Assistant", true, undefined, true, DEFAULT_PROJECT_AGENT],
    ["a project and an agent: that agent", true, "other", true, "other"],
    ["no project and no agent: Assistant too", false, undefined, true, DEFAULT_PROJECT_AGENT],
    ["a catalog without the orchestrator: unbound, no error", true, undefined, false, null],
  ])("%s", async (_name, withProject, agent, shipped, expected) => {
    const host = await open(shipped ? undefined : ["explorer", "other"]);
    const { session } = await host.createSession({ caller: ann, ...(withProject ? { project: await projectOf(host) } : {}), ...(agent === undefined ? {} : { agent }) });
    const binding = (await host.getSessionAgent({ caller: ann, sessionId: session.id })).binding;
    expect(binding === null ? null : binding.agentId).toBe(expected);
  });
});

describe("the delegates of a chat", () => {
  test("a project chat of the orchestrator is offered its allowlist, never itself, without the host option", async () => {
    const host = await open();
    const { session } = await host.createSession({ caller: ann, agent: "orchestrator", project: await projectOf(host) });
    expect(await offered(host, session.id)).toEqual(["agent_builder", "agent_explorer", "agent_reviewer"]);
  });

  test("a chat outside a project is offered the orchestrator's allowlist too", async () => {
    const host = await open();
    const { session } = await host.createSession({ caller: ann, agent: "orchestrator" });
    expect(await offered(host, session.id)).toEqual(["agent_builder", "agent_explorer", "agent_reviewer"]);
  });

  test.each([
    ["no cap by default", undefined, undefined],
    ["a given cap", 2, 2],
  ])("every delegate runs in the background with %s", async (_name, given, cap) => {
    const host = await open();
    const lead = { id: "orchestrator", delegates: ["explorer", "builder", "reviewer"] };
    const made = catalogDelegates(host.kernel.root, {} as never, new Set(), lead, given, () => ({}));
    expect(made.map((one) => [one.name, one.background, one.maxRunning])).toEqual([
      ["agent_explorer", true, cap],
      ["agent_builder", true, cap],
      ["agent_reviewer", true, cap],
    ]);
  });
});

describe("a delegate's task_folder", () => {
  test.each([
    ["a project chat", "p1", "optional"],
    ["a chat with no project", null, undefined],
  ] as const)("%s: the catalog delegates take it only in a project chat", async (_name, projectId, expected) => {
    const host = await open();
    const lead = { id: "orchestrator", delegates: ["builder"] };
    const made = catalogDelegates(host.kernel.root, {} as never, new Set(), lead, undefined, () => (projectId === null ? {} : { issue: "optional", taskFolder: "optional" }));
    expect(made.map((one) => one.taskFolder)).toEqual([expected]);
  });

  test("the host seam makes the folder with lineage: origin orchestrator, parent the lead session", async () => {
    const host = await open();
    const base = mkdtempSync(join(tmpdir(), "host-prj-seam-"));
    dirs.push(base);
    const repo = join(base, "api");
    mkdirSync(repo, { recursive: true });
    runGit(["init", "-q", "-b", "main"], repo);
    runGit(["-c", "user.name=t", "-c", "user.email=t@t", "commit", "-q", "--allow-empty", "-m", "first"], repo);
    const projectId = (await host.createProject({ caller: ann, name: "Seam", repos: [repo] })).project.id;
    const { session } = await host.createSession({ caller: ann, project: projectId });
    const env = await host.env();
    await env.taskFolders!.create(ann, projectId, "feat-x", session.id);
    expect(await host.listWorkspaceLineage({ caller: ann, projectId })).toMatchObject([
      { parentKind: LineageKind.Session, parentId: session.id, childKind: LineageKind.TaskFolder, childId: `${projectId}/feat-x`, origin: LineageOrigin.Orchestrator },
    ]);
    await expect(env.taskFolders!.create(ann, projectId, "../bad", session.id)).rejects.toMatchObject({ code: AiErrorCode.WorkspaceNameInvalid });
  });
});

describe("the reference folders of a session", () => {
  const ctx = (sessionId: string | null) => ({ sessionId }) as never;
  const bindings = (): ProjectBindings => {
    const made = new ProjectBindings();
    made.set("s1", { projectId: "p", name: "Shop", kind: ProjectKind.Coding, folder: "/base/shop", workspace: null, repos: [{ name: "api", path: "/r/api", kind: "git", branch: null, remotes: [], access: "full" }] } as SessionBinding);
    return made;
  };
  const ref = resolve("/refs/docs");

  test("they follow the repos and are read only: a write asks first", () => {
    const made = bindings();
    made.setReferences("s1", [ref]);
    expect(made.foldersOf(ctx("s1"))).toEqual([{ path: "/r/api", access: "full" }, { path: ref, access: "ask" }]);
  });

  test.each([
    ["another session", "s2", []],
    ["a call with no session", null, []],
  ])("%s has none of them", (_name, sessionId, expected) => {
    const made = bindings();
    made.setReferences("s1", [ref]);
    expect(made.foldersOf(ctx(sessionId))).toEqual(expected);
  });

  test("an empty list removes them", () => {
    const made = bindings();
    made.setReferences("s1", [ref]);
    made.setReferences("s1", []);
    expect(made.foldersOf(ctx("s1"))).toEqual([{ path: "/r/api", access: "full" }]);
  });

  test("the project note names them only when there are some", () => {
    const binding = bindings().get("s1")!;
    expect(projectNote(binding).fields["project"]).not.toHaveProperty("read_only_reference_folders");
    expect(projectNote(binding, [ref]).fields["project"]).toHaveProperty("read_only_reference_folders", [ref]);
  });
});
