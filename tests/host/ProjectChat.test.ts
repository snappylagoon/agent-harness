import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

import { AiCallerSchema, parseAgentYaml } from "@agent-harness/core";
import { DEFAULT_PROJECT_AGENT, catalogDelegates, createHost } from "@agent-harness/host";
import type { IHost } from "@agent-harness/host";
import { ProjectBindings, projectNote } from "@agent-harness/host/ProjectBinding";
import type { SessionBinding } from "@agent-harness/host/ProjectBinding";
import { ProjectKind } from "@agent-harness/core";
import { quietChat } from "./QuietChat";

// A chat in a project starts as the shipped orchestrator, is offered the agents of its allowlist as background delegates (with the
// running cap), and reads the reference folders of its layer (read only). The model is the fake provider.

const ann = AiCallerSchema.parse({ id: "ann" });
const dirs: string[] = [];
const hosts: IHost[] = [];

const AGENTS = {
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
      // a temp file the OS still holds
    }
  }
});

const projectOf = async (host: IHost): Promise<string> => (await host.createProject({ caller: ann, name: "Shop" })).project.id;

/** The tool names the model is sent on the first turn of a session. */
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
    ["a project and no agent: the orchestrator", true, undefined, true, DEFAULT_PROJECT_AGENT],
    ["a project and an agent: that agent", true, "other", true, "other"],
    ["no project and no agent: the orchestrator too", false, undefined, true, DEFAULT_PROJECT_AGENT],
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
    const { session } = await host.createSession({ caller: ann, project: await projectOf(host) });
    expect(await offered(host, session.id)).toEqual(["agent_builder", "agent_explorer", "agent_reviewer"]);
  });

  test("a chat outside a project is offered the orchestrator's allowlist too", async () => {
    const host = await open();
    const { session } = await host.createSession({ caller: ann });
    expect(await offered(host, session.id)).toEqual(["agent_builder", "agent_explorer", "agent_reviewer"]);
  });

  test.each([
    ["no cap by default", undefined, undefined],
    ["a given cap", 2, 2],
  ])("every delegate runs in the background with %s", async (_name, given, cap) => {
    const host = await open();
    const lead = { id: "orchestrator", delegates: ["explorer", "builder", "reviewer"] };
    const made = catalogDelegates(host.kernel.root, {} as never, new Set(), lead, given);
    expect(made.map((one) => [one.name, one.background, one.maxRunning])).toEqual([
      ["agent_explorer", true, cap],
      ["agent_builder", true, cap],
      ["agent_reviewer", true, cap],
    ]);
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
    expect(projectNote(binding).text).not.toContain("Reference folders");
    expect(projectNote(binding, [ref]).text).toContain(`Reference folders you may read, not change: ${ref}.`);
  });
});
