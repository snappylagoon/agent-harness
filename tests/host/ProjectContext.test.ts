import { afterEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";

import { AiCallerSchema, parseAgentYaml } from "@agent-harness/core";
import { DEFAULT_PROJECT_AGENT, createHost } from "@agent-harness/host";
import type { IHost } from "@agent-harness/host";
import { renderProjectContextInstructions, scanProjectContext, summarizeProjectContext } from "@agent-harness/host/ProjectContext";
import type { ScriptedBinding } from "@agent-harness/plugin-providers/Fake";
import { projectContextLabels } from "@agent-harness/protocol/ProjectContextKind";
import { quietChat } from "./QuietChat";

const ann = AiCallerSchema.parse({ id: "ann" });
const dirs: string[] = [];
const hosts: IHost[] = [];

const ASSISTANT_YAML = readFileSync(new URL("../../config/agents/assistant.agent.yaml", import.meta.url), "utf8");

function tempDir(prefix = "project-ctx-"): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  dirs.push(dir);
  return dir;
}

function writeSkill(root: string, name: string, body: string): void {
  mkdirSync(join(root, name), { recursive: true });
  writeFileSync(join(root, name, "SKILL.md"), `---\nname: ${name}\ndescription: ${name} description\n---\n${body}`);
}

async function openHost(): Promise<{ host: IHost; dir: string }> {
  const dir = tempDir("host-ctx-");
  const host = await createHost({
    plugins: [
      { id: "storage", module: "@agent-harness/plugin-storage/Storage", options: { url: `libsql:${dir.replaceAll("\\", "/")}/host.db` } },
      { id: "fake", module: "@agent-harness/plugin-providers/Fake", options: { replies: ["done"] } },
      { id: "own", module: "@agent-harness/plugin-harnesses/AgentHarness" },
      { id: "router", module: "@agent-harness/plugin-harnesses/Router" },
      { id: "projects", module: "@agent-harness/plugin-projects/Detect" },
      { id: "builtin", module: "@agent-harness/plugin-tools/Builtin", options: { workspaces: join(dir, "workspaces"), tools: ["file_read"] } },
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
  const parsed = parseAgentYaml(ASSISTANT_YAML);
  if (!parsed.ok) throw new Error(JSON.stringify(parsed.errors));
  root.agents.register(
    DEFAULT_PROJECT_AGENT,
    { definition: parsed.definition, revision: parsed.revision, origin: "shipped", canEdit: false, path: "assistant.agent.yaml", requires: { skills: [], mcp: [], tools: [] } },
    root,
  );
  return { host, dir };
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

describe("scanProjectContext", () => {
  test("discovers AGENTS.md, CLAUDE.md and folder skills across ancestor -> leaf and multiple repos", () => {
    const repoA = tempDir("repo-a-");
    mkdirSync(join(repoA, ".git"));
    writeFileSync(join(repoA, "AGENTS.md"), "Always run scoped tests.");
    writeFileSync(join(repoA, "CLAUDE.md"), "Prefer pure reducers.");
    mkdirSync(join(repoA, "packages", "web"), { recursive: true });
    writeFileSync(join(repoA, "packages", "web", "AGENTS.md"), "Use Base UI render prop.");
    writeSkill(join(repoA, ".agents", "skills"), "orca-cli", "Use orca CLI.");
    writeSkill(join(repoA, ".claude", "skills"), "find-skills", "Find installable skills.");

    const single = scanProjectContext({ roots: [{ label: "repo-a", path: join(repoA, "packages", "web") }] });
    expect(summarizeProjectContext(single)).toEqual({
      contextFiles: ["AGENTS.md", "CLAUDE.md", "packages/web/AGENTS.md"],
      skills: ["find-skills", "orca-cli"],
    });
    const rendered = renderProjectContextInstructions(single.contextFiles);
    expect(rendered).toContain("## AGENTS.md\n\nAlways run scoped tests.");
    expect(rendered).toContain("## CLAUDE.md\n\nPrefer pure reducers.");
    expect(rendered).toContain("## packages/web/AGENTS.md\n\nUse Base UI render prop.");

    const repoB = tempDir("repo-b-");
    mkdirSync(join(repoB, ".git"));
    writeFileSync(join(repoB, "Agents.md"), "Repo B rules.");
    const multi = scanProjectContext({
      roots: [
        { label: "alpha", path: repoA },
        { label: "beta", path: repoB },
      ],
    });
    expect(summarizeProjectContext(multi).contextFiles).toEqual(["alpha/AGENTS.md", "alpha/CLAUDE.md", "beta/Agents.md"]);
  });
});

describe("host integration for project context and folder skills", () => {
  test("projects.get, sessions.workspace.get, skills.list and model prompt snapshots include discovered AGENTS.md and folder skills", async () => {
    const { host } = await openHost();
    const repo = tempDir("live-repo-");
    mkdirSync(join(repo, ".git"));
    writeFileSync(join(repo, "AGENTS.md"), "PROJECT_RULE_MARKER: follow strict naming.");
    writeFileSync(join(repo, "CLAUDE.md"), "CLAUDE_RULE_MARKER: keep slices vertical.");
    writeSkill(join(repo, ".agents", "skills"), "orca-cli", "Operate Orca worktrees.");
    writeSkill(join(repo, ".claude", "skills"), "wait-what", "Double check assumptions.");

    const created = await host.createProject({ caller: ann, name: "Live", repos: [repo] });
    expect(created.projectContext).toEqual({
      contextFiles: ["AGENTS.md", "CLAUDE.md"],
      skills: ["orca-cli", "wait-what"],
    });

    const fetched = await host.getProject({ caller: ann, projectId: created.project.id });
    expect(fetched.projectContext).toEqual(created.projectContext);

    const read = (kind: "context_file" | "skill", name: string) => host.getProjectContext({ caller: ann, projectId: created.project.id, kind, name });
    expect((await read("context_file", "AGENTS.md")).content).toBe("PROJECT_RULE_MARKER: follow strict naming.");
    expect((await read("skill", "orca-cli")).content).toContain("Operate Orca worktrees.");
    await expect(read("context_file", "../secret")).rejects.toMatchObject({ code: "file_not_found" });

    const { session } = await host.createSession({ caller: ann, project: created.project.id });
    const workspace = await host.sessionWorkspace({ caller: ann, sessionId: session.id });
    expect(workspace.projectContext).toEqual({
      contextFiles: ["AGENTS.md", "CLAUDE.md"],
      skills: ["orca-cli", "wait-what"],
    });

    const sessionSkills = await host.listSkills({ caller: ann, sessionId: session.id });
    expect(sessionSkills.items.map((item) => item.name)).toEqual(expect.arrayContaining(["agha", "orca-cli", "wait-what"]));

    const globalSkills = await host.listSkills({ caller: ann });
    expect(globalSkills.items.map((item) => item.name)).not.toContain("orca-cli");

    await host.generate({ caller: ann, sessionId: session.id, message: "Hello" });
    const fake = (host.kernel.root.providers.get("fake") as unknown as { factory(): ScriptedBinding }).factory();
    const systemTexts = fake.requests
      .flatMap((req) => req.messages)
      .filter((msg) => msg.role === "system")
      .map((msg) => (typeof msg.content === "string" ? msg.content : JSON.stringify(msg.content)))
      .join("\n\n");
    expect(systemTexts).toContain("PROJECT_RULE_MARKER: follow strict naming.");
    expect(systemTexts).toContain("CLAUDE_RULE_MARKER: keep slices vertical.");
    expect(systemTexts).toContain("available_skills:\n  - name: orca-cli");
    expect(systemTexts).toContain("  - name: wait-what");
  });
});

test("a landing selection excludes one repo's instructions from the session prompt without changing discovery or disk", async () => {
  const { host } = await openHost();
  const repos = [tempDir("excluded-repo-"), tempDir("included-repo-")];
  for (const [index, repo] of repos.entries()) {
    mkdirSync(join(repo, ".git"));
    writeFileSync(join(repo, "AGENTS.md"), index === 0 ? "EXCLUDED_REPO_MARKER" : "INCLUDED_REPO_MARKER");
  }
  const project = await host.createProject({ caller: ann, name: "Selection", repos });
  const excluded = project.projectContext.contextFiles.find((name) => name.startsWith(`${basename(repos[0]!)}/`))!;
  expect(excluded).toBeDefined();
  const { session } = await host.createSession({ caller: ann, project: project.project.id, labels: projectContextLabels([excluded]) });
  expect((await host.sessionWorkspace({ caller: ann, sessionId: session.id })).projectContext!.contextFiles).not.toContain(excluded);
  await host.generate({ caller: ann, sessionId: session.id, message: "Hello" });
  const fake = (host.kernel.root.providers.get("fake") as unknown as { factory(): ScriptedBinding }).factory();
  const system = fake.requests.flatMap((request) => request.messages).filter((message) => message.role === "system").map((message) => JSON.stringify(message.content)).join("\n");
  expect(system).not.toContain("EXCLUDED_REPO_MARKER");
  expect(system).toContain("INCLUDED_REPO_MARKER");
  expect((await host.getProject({ caller: ann, projectId: project.project.id })).projectContext.contextFiles).toContain(excluded);
  expect(readFileSync(join(repos[0]!, "AGENTS.md"), "utf8")).toBe("EXCLUDED_REPO_MARKER");
});
