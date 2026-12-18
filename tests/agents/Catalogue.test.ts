import { afterEach, describe, expect, spyOn, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { hostAgentCatalog } from "../../packages/host/src/BoundAgent";
import { bootHarness } from "@agent-harness/kernel";
import type { IKernel } from "@agent-harness/kernel";
import { PROJECT_AGENTS_FOLDER } from "@agent-harness/plugin-agents";

// The agents catalogue (docs/AGENTS.md): the `agents-directory` plugin reads `*.agent.yaml` of the shipped, user, project and bundle scopes into the
// `agents` registry. A name of a higher scope shadows the lower, a bundle's agent is namespaced, a bad file is refused and the last good one stays.

let kernel: IKernel | undefined;
const dirs: string[] = [];
const refused: string[] = [];
const warned: string[] = [];
let warnSpy: ReturnType<typeof spyOn> | undefined;

afterEach(async () => {
  await kernel?.dispose();
  kernel = undefined;
  warnSpy?.mockRestore();
  refused.length = 0;
  warned.length = 0;
  for (const dir of dirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

const folder = (): string => {
  const dir = mkdtempSync(join(tmpdir(), "agents-dir-"));
  dirs.push(dir);
  return dir;
};
const agentText = (slug: string, description: string, extra = ""): string => `version: 1\nagent: ${slug}\ndescription: ${description}\ninstructions: Be ${slug}.\n${extra}`;
const put = (dir: string, slug: string, description: string, extra = ""): void => {
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, `${slug}.agent.yaml`), agentText(slug, description, extra));
};

/** The three folders of a test: the user's, a project's agents folder (the project is `project`) and a bundle's. */
const places = (root: string) => ({ user: join(root, "user"), project: join(root, "project"), projectAgents: join(root, "project", PROJECT_AGENTS_FOLDER), bundle: join(root, "bundle") });

// the warnings of the first read are told while the plugin mounts, before a listener can be added: they are read from the console line the plugin writes
async function boot(options: Record<string, unknown>): Promise<void> {
  warnSpy = spyOn(console, "warn").mockImplementation((line: unknown) => {
    if (String(line).startsWith("agent warning: ")) {
      warned.push(String(line));
    }
  });
  kernel = await bootHarness({ plugins: [{ id: "agents-directory", module: "@agent-harness/plugin-agents/Directory", options }] as never });
  const on = kernel.root as unknown as { on(name: string, listener: (event: { message: string }) => void): void };
  on.on("agents/refused", (event) => void refused.push(event.message));
  kernel.watch();
}

const entry = (id: string) => kernel!.root.agents.get(id);
const ids = (): string[] => kernel!.root.agents.ids().sort();

async function until(check: () => boolean, what: string, ms = 6000): Promise<void> {
  const stop = Date.now() + ms;
  while (Date.now() < stop) {
    if (check()) {
      return;
    }
    await new Promise((resolve) => setTimeout(resolve, 30));
  }
  throw new Error(`STALE: ${what}`);
}

describe("the agents catalogue", () => {
  test("the shipped examples are read-only and name only what the app ships", async () => {
    await boot({ shipped: true });
    expect(ids()).toEqual(["builder", "code-reviewer", "computer-operator", "explorer", "orchestrator", "researcher", "reviewer", "web-researcher"]);
    expect(entry("code-reviewer")).toMatchObject({ origin: "shipped", canEdit: false, requires: { skills: [], mcp: [], tools: ["bash"] } });
    expect(entry("researcher")?.requires.tools).toEqual(["bash"]);
  });

  test("an agent that names an instructionsFile carries its text (what a bind snapshots as the instructions)", async () => {
    const root = folder();
    const { user } = places(root);
    mkdirSync(user, { recursive: true });
    writeFileSync(join(user, "filed.agent.yaml"), "version: 1\nagent: filed\ndescription: d\ninstructionsFile: filed.prompt.md\n");
    writeFileSync(join(user, "filed.prompt.md"), "FILE TEXT");
    await boot({ user });
    expect((entry("filed") as { instructionsText?: string }).instructionsText).toBe("FILE TEXT");
    expect((await hostAgentCatalog(kernel!.root as never).get("filed"))?.instructionsText).toBe("FILE TEXT");
  });

  test.each([
    ["a user agent", "alpha", "user", true],
    ["a project agent", "alpha", "project", true],
    ["a bundle agent", "acme:alpha", "bundle:acme", false],
  ])("%s has its origin, and only a user or project agent can be edited", async (name, id, origin, canEdit) => {
    const where = places(folder());
    put(name === "a project agent" ? where.projectAgents : name === "a user agent" ? where.user : where.bundle, "alpha", "Here");
    await boot({ user: where.user, projects: [where.project], bundles: { acme: where.bundle } });
    expect(entry(id)).toMatchObject({ origin, canEdit });
    expect(entry(id)?.version).toBe(entry(id)?.revision);
  });

  test.each([
    ["a user file shadows a shipped one", "code-reviewer", "(shipped)", (where: ReturnType<typeof places>) => put(where.user, "code-reviewer", "From user")],
    [
      "a project file shadows a user one",
      "alpha",
      "(user)",
      (where: ReturnType<typeof places>) => {
        put(where.user, "alpha", "From user");
        put(where.projectAgents, "alpha", "From project");
      },
    ],
  ])("%s, and the loser is announced", async (_name, id, loser, setUp) => {
    const where = places(folder());
    setUp(where);
    await boot({ shipped: true, user: where.user, projects: [where.project] });
    expect(entry(id)?.description).toStartWith("From ");
    expect(entry(id)?.origin).not.toBe("shipped");
    expect(warned.join("\n")).toContain("is shadowed by");
    expect(warned.join("\n")).toContain(loser);
  });

  test("a bundle agent never shadows, and is never shadowed", async () => {
    const where = places(folder());
    put(where.user, "triage", "Mine");
    put(where.bundle, "triage", "Theirs");
    await boot({ user: where.user, bundles: { acme: where.bundle } });
    expect(ids()).toEqual(["acme:triage", "triage"]);
    expect(warned).toEqual([]);
  });

  test("a file dropped in the folder appears, an edit is followed, a removal goes", async () => {
    const dir = folder();
    await boot({ user: dir });
    expect(ids()).toEqual([]);
    put(dir, "alpha", "One");
    await until(() => entry("alpha")?.description === "One", "the new file appears");
    const first = entry("alpha")?.revision;
    put(dir, "alpha", "Two");
    await until(() => entry("alpha")?.description === "Two", "the edit is followed");
    expect(entry("alpha")?.revision).not.toBe(first);
    rmSync(join(dir, "alpha.agent.yaml"));
    await until(() => ids().length === 0, "the removal is followed");
  });

  test("a broken edit is refused once naming the key, the last good version stays, a fix follows", async () => {
    const dir = folder();
    put(dir, "alpha", "Good");
    await boot({ user: dir });
    put(dir, "alpha", "Bad", "limits: { maxStep: 3 }\n");
    await until(() => refused.length === 1, "the bad edit is refused");
    expect(refused[0]).toContain("limits.maxStep");
    expect(entry("alpha")?.description).toBe("Good");
    put(dir, "alpha", "Fixed");
    await until(() => entry("alpha")?.description === "Fixed", "the fix is followed");
  });

  test.each([
    ["not YAML", "{ nope"],
    ["a server address", agentText("beta", "x", "url: https://example.com\n")],
    ["an unknown key", agentText("beta", "x", "colour: red\n")],
  ])("a file with %s is refused and the others still load", async (_name, text) => {
    const dir = folder();
    put(dir, "alpha", "Good");
    writeFileSync(join(dir, "beta.agent.yaml"), text);
    await boot({ user: dir });
    expect(ids()).toEqual(["alpha"]);
  });

  test("a bundle agent may not carry approvals", async () => {
    const dir = folder();
    put(dir, "alpha", "x", "approvals: { autoApprove: read }\n");
    await boot({ bundles: { acme: dir } });
    expect(ids()).toEqual([]);
  });

  test("a file named for another slug loads and is warned about", async () => {
    const dir = folder();
    writeFileSync(join(dir, "copy.agent.yaml"), agentText("alpha", "x"));
    await boot({ user: dir });
    expect(ids()).toEqual(["alpha"]);
    expect(warned[0]).toContain("name it alpha.agent.yaml");
  });

  test("requires is computed from the file", async () => {
    const dir = folder();
    put(dir, "alpha", "x", 'skills: [review-checklist, { name: "bundle:style", hash: 0123456789ab }]\nmcp: [github]\ntools: { enabled: [file_read] }\n');
    await boot({ user: dir });
    expect(entry("alpha")?.requires).toEqual({ skills: [{ name: "bundle:style", hash: "0123456789ab" }, { name: "review-checklist" }], mcp: ["github"], tools: ["file_read"] });
  });
});
