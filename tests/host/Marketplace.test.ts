import { afterEach, describe, expect, test } from "bun:test";
import { cpSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

import { AiAgent } from "@agent-harness/agent";
import { createHost } from "@agent-harness/host";
import type { IHost } from "@agent-harness/host";
import { StaticAgentSource } from "@agent-harness/sessions/Agents";
import { ScriptedGenerator, answer } from "../agent/EngineSupport";


const dirs: string[] = [];
const hosts: IHost[] = [];

const put = (root: string, path: string, content: string): void => {
  mkdirSync(dirname(join(root, path)), { recursive: true });
  writeFileSync(join(root, path), content);
};

function marketplaceFolder(): string {
  const root = mkdtempSync(join(tmpdir(), "host-mk-market-"));
  dirs.push(root);
  put(root, "plugins/tools/.claude-plugin/plugin.json", JSON.stringify({ name: "tools", version: "1.0.0" }));
  put(root, "plugins/tools/skills/lint/SKILL.md", "---\ndescription: Lint it\n---\nLint.");
  put(root, ".claude-plugin/marketplace.json", JSON.stringify({ name: "team", plugins: [{ name: "tools", source: "./plugins/tools" }] }));
  return root;
}

async function open(withMarketplace: boolean): Promise<IHost> {
  const dir = mkdtempSync(join(tmpdir(), "host-mk-"));
  dirs.push(dir);
  const slash = dir.replaceAll("\\", "/");
  const state = join(dir, "plugins");
  const host = await createHost({
    plugins: [
      { id: "clock", module: "@agent-harness/plugin-clock/Manual", options: { start: "2031-05-06T07:08:09Z" } },
      { id: "storage", module: "@agent-harness/plugin-storage/Storage", options: { url: `libsql:${slash}/host.db` } },
      { id: "fake", module: "@agent-harness/plugin-providers/Fake", options: { replies: ["unused"] } },
      { id: "own", module: "@agent-harness/plugin-harnesses/AgentHarness" },
      { id: "router", module: "@agent-harness/plugin-harnesses/Router" },
      ...(withMarketplace
        ? [
            { id: "marketplace", module: "@agent-harness/plugin-marketplace/Marketplace", options: { stateDir: state } },
            { id: "bundles", module: "@agent-harness/plugin-marketplace/Bundles", options: { stateDir: state } },
          ]
        : []),
    ] as never,
    agents: new StaticAgentSource((_session, _config, commit) => new AiAgent("agent", { model: "test:m", client: new ScriptedGenerator(answer("done")), commit })),
    polling: { cancelSeconds: 0.05, heartbeatSeconds: 0.05 },
    loops: { recovery: false },
  });
  hosts.push(host);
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

const codeOf = async (work: () => unknown): Promise<string | undefined> => {
  try {
    await work();
  } catch (error) {
    return (error as { code?: string }).code;
  }
  return undefined;
};

describe("a host with the marketplace mounted", () => {
  test("adds a marketplace, refuses an untrusted install, installs a trusted one, and the skill shows in skills.list", async () => {
    const host = await open(true);
    await host.marketplaceAdd({ kind: "marketplace", ref: marketplaceFolder() });
    expect(host.marketplaceList()).toMatchObject({ marketplaces: [{ name: "team", plugins: 1 }], plugins: [{ plugin: "tools", installed: [] }], scopes: ["user"] });
    expect(await host.marketplaceInspect({ kind: "plugin", ref: "tools@team" })).toMatchObject({ version: "1.0.0", contents: { skills: 1 } });
    expect(await codeOf(() => host.marketplaceAdd({ kind: "plugin", ref: "tools@team" }))).toBe("marketplace_needs_trust");
    await host.marketplaceAdd({ kind: "plugin", ref: "tools@team", trusted: true });
    await until(async () => (await host.listSkills({ caller: { id: "ann" } as never })).items.some((skill) => skill.name === "tools:lint"), "the installed skill is mounted");
    host.marketplaceSetEnabled({ ref: "tools@team", enabled: false });
    await until(async () => !(await host.listSkills({ caller: { id: "ann" } as never })).items.some((skill) => skill.name === "tools:lint"), "a disabled plugin's skill is gone");
  });

  test("a marketplace add that clones keeps the event loop free while git runs", async () => {
    const host = await open(true);
    const source = marketplaceFolder();
    const store = (host.kernel.root as unknown as { marketplace: { store: { git: unknown } } }).marketplace.store;
    store.git = async (args: readonly string[]): Promise<string> => {
      await new Promise((resolve) => setTimeout(resolve, 200));
      cpSync(source, args[args.length - 1] as string, { recursive: true });
      return "";
    };
    let ticked = false;
    setTimeout(() => {
      ticked = true;
    }, 20);
    const added = host.marketplaceAdd({ kind: "marketplace", ref: "https://example.test/team.git" });
    expect(ticked).toBe(false);
    await added;
    expect(ticked).toBe(true);
    expect(host.marketplaceList().marketplaces).toMatchObject([{ name: "team" }]);
  });

  test("a store refusal leaves with a marketplace_ code and its details", async () => {
    const host = await open(true);
    expect(await codeOf(() => host.marketplaceRemove({ kind: "marketplace", ref: "nothing" }))).toBe("marketplace_not_found");
    expect(await codeOf(() => host.marketplaceAdd({ kind: "marketplace", ref: "not a source" }))).toBe("marketplace_invalid");
  });
});

describe("a host without the marketplace rows", () => {
  test.each(["marketplaceList", "marketplaceInspect", "marketplaceAdd", "marketplaceUpdate", "marketplaceRemove", "marketplaceSetEnabled"] as const)("%s answers marketplace_not_configured", async (method) => {
    const host = await open(false);
    expect(await codeOf(() => (host[method] as (input: unknown) => unknown)({ kind: "marketplace", ref: "x", enabled: true }))).toBe("marketplace_not_configured");
  });
});

async function until(done: () => boolean | Promise<boolean>, what: string): Promise<void> {
  const stop = Date.now() + 10_000;
  while (!(await done())) {
    if (Date.now() > stop) {
      throw new Error(`STALE: ${what}`);
    }
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
}
