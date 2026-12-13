import { afterEach, describe, expect, test } from "bun:test";
import { join } from "node:path";

import { AiAgent } from "@agent-harness/agent";
import { AiCallerSchema } from "@agent-harness/core";
import { createHost } from "@agent-harness/host";
import type { IHost } from "@agent-harness/host";
import { StaticAgentSource } from "@agent-harness/sessions/Agents";
import { ScriptedGenerator, answer } from "../agent/EngineSupport";
import { quietChat } from "../host/QuietChat";
import { bundle, catalogue, cleanTemp, commitAll, put, temp } from "./Support";

// The whole of S5 and S6 through a running host: a person adds a marketplace and installs a plugin with the `/plugin:*` commands, the bundle's skills and
// commands appear (and go when it is uninstalled), a bundle in a folder loads, and what is not allowed is refused.

const ann = AiCallerSchema.parse({ id: "ann" });
const hosts: IHost[] = [];

afterEach(async () => {
  await Promise.all(hosts.splice(0).map((host) => host.dispose()));
  cleanTemp();
});

async function open(extra: { policy?: unknown; bundlesDirectory?: string } = {}): Promise<{ host: IHost; sessionId: string; state: string }> {
  const dir = temp("mk-host-");
  const state = join(dir, "plugins-state");
  const host = await createHost({
    plugins: [
      { id: "clock", module: "@agent-harness/plugin-clock/Manual", options: { start: "2031-05-06T07:08:09Z" } },
      { id: "storage", module: "@agent-harness/plugin-storage/Storage", options: { url: `libsql:${dir.replaceAll("\\", "/")}/host.db` } },
      { id: "fake", module: "@agent-harness/plugin-providers/Fake", options: { replies: ["unused"] } },
      { id: "own", module: "@agent-harness/plugin-harnesses/AgentHarness" },
      { id: "router", module: "@agent-harness/plugin-harnesses/Router" },
      { id: "marketplace", module: "@agent-harness/plugin-marketplace/Marketplace", options: { stateDir: state, ...(extra.policy === undefined ? {} : { policy: extra.policy }) } },
      { id: "bundles", module: "@agent-harness/plugin-marketplace/Bundles", options: { stateDir: state, ...(extra.bundlesDirectory === undefined ? {} : { directory: extra.bundlesDirectory }) } },
    ] as never,
    agents: new StaticAgentSource((_session, _config, commit) => new AiAgent("agent", { model: "test:m", client: new ScriptedGenerator(answer("done")), commit })),
    polling: { cancelSeconds: 0.05, heartbeatSeconds: 0.05 },
    loops: { recovery: false },
  } as never);
  hosts.push(host);
  await quietChat(host);
  const sessionId = (await host.createSession({ caller: ann })).session.id;
  return { host, sessionId, state };
}

const run = async (host: IHost, sessionId: string, command: string, args: string, confirmed = false): Promise<{ ok: boolean; message: string }> => {
  const out = await host.runCommand({ caller: ann, sessionId, command, arguments: args, confirmed });
  if (out.kind !== "action") {
    throw new Error(`/${command} is not an action`);
  }
  return { ok: out.ok, message: out.message };
};

async function until(check: () => Promise<boolean>, what: string, ms = 8000): Promise<void> {
  const stop = Date.now() + ms;
  while (Date.now() < stop) {
    if (await check()) {
      return;
    }
    await new Promise((resolve) => setTimeout(resolve, 40));
  }
  throw new Error(`STALE: ${what}`);
}

const names = async (host: IHost): Promise<string[]> => (await host.listCommands({ caller: ann })).items.map((item) => item.name);

function marketplaceFolder(): string {
  const root = temp("mk-market-");
  bundle(join(root, "plugins", "tools"), {
    name: "tools",
    version: "1.0.0",
    skills: { lint: "Lint $ARGUMENTS." },
    commands: { fix: "Fix $ARGUMENTS" },
    files: { "skills/lint/scripts/run.sh": "echo lint", "agents/reviewer.agent.yaml": "version: 1\nagent: reviewer\ndescription: Reviews\ninstructions: Review.\nskills: [tools:lint]\n" },
  });
  return catalogue(root, "team", [{ name: "tools", source: "./plugins/tools", description: "Linting" }]);
}

describe("through the /plugin commands", () => {
  test("add, inspect, install: the bundle's skill and command appear, and uninstall takes them away", async () => {
    const { host, sessionId } = await open();
    const market = marketplaceFolder();

    expect(await run(host, sessionId, "plugin:marketplace-add", market)).toMatchObject({ ok: true, message: expect.stringContaining("Added team: 1 plugin(s)") });
    expect((await run(host, sessionId, "plugin:list", "")).message).toContain("tools@team");

    const inspected = await run(host, sessionId, "plugin:inspect", "tools@team");
    expect(inspected.message).toContain("1 skill(s), 1 command(s), 1 agent(s) (reviewer: tools:lint), 1 script file(s) (skills/lint/scripts/run.sh)");
    expect(await names(host)).not.toContain("tools:lint");
    expect(host.kernel.root.agents.get("tools:reviewer")).toBeUndefined();

    // an install asks for confirmation first: unconfirmed it is refused, and nothing is installed
    await expect(run(host, sessionId, "plugin:install", "tools@team")).rejects.toThrow(/asks for confirmation/);
    expect(await names(host)).not.toContain("tools:lint");

    expect(await run(host, sessionId, "plugin:install", "tools@team", true)).toMatchObject({ ok: true, message: expect.stringContaining("Installed tools@team 1.0.0 (user)") });
    await until(async () => (await names(host)).includes("tools:lint"), "the installed skill is a command");
    expect(await names(host)).toEqual(expect.arrayContaining(["tools:lint", "tools:fix"]));
    expect(host.kernel.root.skills.get("tools:lint")?.invoke?.({ arguments: "the diff" })).toBe("Lint the diff.");
    // the bundle's agent is in the catalogue, read-only, with no skill missing (it names its own bundle's)
    expect(host.kernel.root.agents.get("tools:reviewer")).toMatchObject({ origin: "bundle:tools", canEdit: false });
    expect(host.listAgents().items.find((one) => one.id === "tools:reviewer")?.missing.skills).toEqual([]);

    expect(await run(host, sessionId, "plugin:disable", "tools@team")).toMatchObject({ ok: true });
    await until(async () => !(await names(host)).includes("tools:lint"), "a disabled plugin goes");
    expect(host.kernel.root.agents.get("tools:reviewer")).toBeUndefined();
    expect(await run(host, sessionId, "plugin:enable", "tools@team")).toMatchObject({ ok: true });
    await until(async () => (await names(host)).includes("tools:lint"), "an enabled plugin comes back");

    expect(await run(host, sessionId, "plugin:uninstall", "tools@team")).toMatchObject({ ok: true });
    await until(async () => !(await names(host)).includes("tools:fix"), "an uninstalled plugin goes");
    expect(host.kernel.root.skills.get("tools:lint")).toBeUndefined();
    expect(host.kernel.root.agents.get("tools:reviewer")).toBeUndefined();
  }, 30_000);

  test("a refusal is a message the person reads, with its code", async () => {
    const { host, sessionId } = await open();
    expect(await run(host, sessionId, "plugin:install", "nope@nowhere", true)).toMatchObject({ ok: false, message: expect.stringContaining("[not_found]") });
    expect(await run(host, sessionId, "plugin:marketplace-add", "not a source")).toMatchObject({ ok: false, message: expect.stringContaining("[invalid]") });
  });

  test("the deployment's policy refuses a marketplace it does not allow", async () => {
    const { host, sessionId } = await open({ policy: { allowedSources: ["github:acme/*"] } });
    expect(await run(host, sessionId, "plugin:marketplace-add", marketplaceFolder())).toMatchObject({ ok: false, message: expect.stringContaining("[source_not_allowed]") });
  });

  test("a git marketplace and a pinned git plugin install end to end", async () => {
    const { host, sessionId } = await open();
    const plugin = temp("mk-repo-");
    bundle(plugin, { name: "remote", version: "1.0.0", skills: { go: "Going $ARGUMENTS" } });
    const pin = commitAll(plugin);
    put(plugin, "notes.txt", "later");
    commitAll(plugin, "later");
    const market = catalogue(temp("mk-market-"), "net", [{ name: "remote", source: { source: "url", url: plugin, sha: pin } }]);
    commitAll(market);
    expect(await run(host, sessionId, "plugin:marketplace-add", `file:///${market.replaceAll("\\", "/")}`)).toMatchObject({ ok: true });
    expect(await run(host, sessionId, "plugin:install", "remote@net", true)).toMatchObject({ ok: true });
    await until(async () => (await names(host)).includes("remote:go"), "the git plugin's skill");
    expect((await run(host, sessionId, "plugin:list", "")).message).toContain("remote@net");
  }, 30_000);
});

describe("a bundle in a folder", () => {
  test("loads its skills and commands, and a bundle that is not one is refused while the others load", async () => {
    const parent = temp("mk-bundles-");
    bundle(join(parent, "good"), { name: "good", skills: { hello: "Hello." }, commands: { ping: "Ping" } });
    put(parent, "bad/.claude-plugin/plugin.json", "{nope");
    const { host } = await open({ bundlesDirectory: parent });
    expect(await names(host)).toEqual(expect.arrayContaining(["good:hello", "good:ping"]));
    expect(host.kernel.root.skills.get("good:hello")?.invoke?.({})).toBe("Hello.");
  });
});
