import { afterEach, describe, expect, test } from "bun:test";
import { cpSync, existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

import { MarketplaceError, MarketplaceErrorCode, MarketplaceStore, PROJECT_STATE_FOLDER, Scope, runGit } from "@agent-harness/plugin-marketplace";
import type { IMarketplacePolicy } from "@agent-harness/plugin-marketplace";
import { bundle, catalogue, cleanTemp, commitAll, fileUrl, put, temp } from "./Support";


afterEach(cleanTemp);

async function codeOf(work: () => unknown): Promise<string> {
  try {
    await work();
  } catch (error) {
    if (error instanceof MarketplaceError) {
      return error.code;
    }
    throw error;
  }
  return "none";
}

type Setup = { store: MarketplaceStore; state: string; project: string; changes: number };

function open(policy?: IMarketplacePolicy): Setup {
  const state = temp("mk-state-");
  const project = temp("mk-project-");
  const setup: Setup = { store: null as never, state, project, changes: 0 };
  setup.store = new MarketplaceStore({ stateDir: state, project, ...(policy === undefined ? {} : { policy }), onChange: () => void (setup.changes += 1) });
  return setup;
}

function folderMarketplace(): string {
  const root = temp("mk-market-");
  bundle(join(root, "plugins", "tools"), { name: "tools", version: "1.0.0", skills: { lint: "Lint it." }, files: { "skills/lint/scripts/run.sh": "echo lint" } });
  bundle(join(root, "plugins", "prose"), { name: "prose", version: "0.1.0", skills: { hi: "Hi." } });
  return catalogue(root, "team", [
    { name: "tools", source: "./plugins/tools", description: "Linting", version: "1.0.0" },
    { name: "prose", source: "./plugins/prose" },
  ]);
}

describe("a folder marketplace", () => {
  test("is added where it is and lists its plugins", async () => {
    const { store } = open();
    expect(await store.addMarketplace(folderMarketplace())).toEqual({ name: "team", plugins: 2 });
    expect(store.listPlugins().map((one) => `${one.plugin}@${one.marketplace}`)).toEqual(["tools@team", "prose@team"]);
    expect(store.listMarketplaces()).toMatchObject([{ name: "team", kind: "directory", plugins: 2 }]);
  });

  test.each<[what: string, set: (root: string) => void, code: string]>([
    ["with no catalogue", () => undefined, "invalid"],
    ["with a catalogue that is not JSON", (root) => put(root, ".claude-plugin/marketplace.json", "{nope"), "invalid"],
    ["with a plugin whose source is a bare name", (root) => put(root, ".claude-plugin/marketplace.json", '{"name":"m","plugins":[{"name":"x","source":"x"}]}'), "invalid"],
  ])("a marketplace %s is refused", async (_what, set, code) => {
    const root = temp();
    set(root);
    expect(await codeOf(() => open().store.addMarketplace(root))).toBe(code);
  });

  test("the same name twice is refused", async () => {
    const { store } = open();
    await store.addMarketplace(folderMarketplace());
    expect(await codeOf(() => store.addMarketplace(folderMarketplace()))).toBe(MarketplaceErrorCode.Already);
  });
});

describe("installing", () => {
  test("is refused until trusted, and says what the bundle ships", async () => {
    const { store } = open();
    await store.addMarketplace(folderMarketplace());
    let details: Record<string, unknown> = {};
    try {
      await store.install("tools@team");
    } catch (error) {
      expect((error as MarketplaceError).code).toBe(MarketplaceErrorCode.NeedsTrust);
      details = (error as MarketplaceError).details;
    }
    expect(details["contents"]).toMatchObject({ name: "tools", skills: 1, scripts: ["skills/lint/scripts/run.sh"] });
    expect(store.listInstalled()).toEqual([]);
  });

  test("inspect tells the same without installing", async () => {
    const { store } = open();
    await store.addMarketplace(folderMarketplace());
    expect(await store.inspect("tools@team")).toMatchObject({ version: "1.0.0", contents: { scripts: ["skills/lint/scripts/run.sh"] } });
    expect(store.listInstalled()).toEqual([]);
  });

  test("a trusted install copies the bundle into the cache, records it and is a change", async () => {
    const { store, state } = open();
    await store.addMarketplace(folderMarketplace());
    const done = await store.install("tools@team", { trusted: true });
    expect(done).toMatchObject({ spec: "tools@team", scope: "user", version: "1.0.0", changed: true, commit: null });
    expect(existsSync(join(done.installPath, ".claude-plugin", "plugin.json"))).toBe(true);
    expect(existsSync(join(done.installPath, "skills", "lint", "scripts", "run.sh"))).toBe(true);
    expect(JSON.parse(readFileSync(join(state, "installed.json"), "utf8")).plugins["tools@team"]).toMatchObject({ version: "1.0.0", enabled: true });
    expect(store.enabledBundles()).toEqual([done.installPath]);
  });

  test("again is no change", async () => {
    const { store } = open();
    await store.addMarketplace(folderMarketplace());
    await store.install("prose@team", { trusted: true });
    expect((await store.install("prose@team", { trusted: true })).changed).toBe(false);
  });

  test.each<[what: string, spec: string, code: string]>([
    ["a plugin the catalogue does not list", "nope@team", "not_found"],
    ["a marketplace that is not added", "tools@nowhere", "not_found"],
    ["a name that is not plugin@marketplace", "tools", "invalid"],
  ])("refuses %s", async (_what, spec, code) => {
    const { store } = open();
    await store.addMarketplace(folderMarketplace());
    expect(await codeOf(() => store.install(spec, { trusted: true }))).toBe(code);
  });

  test("refuses a bundle whose name is not the catalogue's", async () => {
    const root = temp();
    bundle(join(root, "p"), { name: "other" });
    catalogue(root, "m", [{ name: "wanted", source: "./p" }]);
    const { store } = open();
    await store.addMarketplace(root);
    expect(await codeOf(() => store.install("wanted@m", { trusted: true }))).toBe(MarketplaceErrorCode.Invalid);
  });

  test("refuses a relative source that leaves the marketplace, and an npm source", async () => {
    const root = temp();
    bundle(join(temp(), "outside"), { name: "x" });
    catalogue(root, "m", [
      { name: "escape", source: "./../../etc" },
      { name: "viaNpm", source: { source: "npm", package: "left-pad" } },
    ].map((one) => ({ ...one, name: one.name.toLowerCase().replace("vianpm", "via-npm") })));
    const { store } = open();
    await store.addMarketplace(root);
    expect(await codeOf(() => store.install("escape@m", { trusted: true }))).toBe(MarketplaceErrorCode.Invalid);
    expect(await codeOf(() => store.install("via-npm@m", { trusted: true }))).toBe(MarketplaceErrorCode.UnsupportedSource);
  });
});

describe("scopes", () => {
  test("project and local state live in the project, user state in the state folder", async () => {
    const { store, state, project } = open();
    await store.addMarketplace(folderMarketplace());
    await store.install("prose@team", { trusted: true, scope: Scope.Project });
    await store.install("tools@team", { trusted: true, scope: Scope.Local });
    expect(existsSync(join(project, PROJECT_STATE_FOLDER, "plugins.json"))).toBe(true);
    expect(existsSync(join(project, PROJECT_STATE_FOLDER, "plugins.local.json"))).toBe(true);
    expect(existsSync(join(state, "installed.json"))).toBe(false);
    expect(store.listInstalled().map((one) => `${one.spec}:${one.scope}`).sort()).toEqual(["prose@team:project", "tools@team:local"]);
  });

  test("a project scope with no project is refused", async () => {
    const store = new MarketplaceStore({ stateDir: temp(), project: null });
    await store.addMarketplace(folderMarketplace());
    expect(await codeOf(() => store.install("prose@team", { trusted: true, scope: Scope.Project }))).toBe(MarketplaceErrorCode.Invalid);
  });

  test("the most specific scope decides whether a plugin is on", async () => {
    const { store } = open();
    await store.addMarketplace(folderMarketplace());
    await store.install("prose@team", { trusted: true, scope: Scope.User });
    await store.install("prose@team", { trusted: true, scope: Scope.Local });
    expect(store.enabledBundles()).toHaveLength(1);
    store.setEnabled("prose@team", false, Scope.Local);
    expect(store.enabledBundles()).toEqual([]);
    store.setEnabled("prose@team", true, Scope.Local);
    store.setEnabled("prose@team", false, Scope.User);
    expect(store.enabledBundles()).toHaveLength(1);
  });

  test("a plugin a project names that this machine has not installed is left out, not an error", async () => {
    const { store, project } = open();
    await store.addMarketplace(folderMarketplace());
    put(project, `${PROJECT_STATE_FOLDER}/plugins.json`, JSON.stringify({ version: 1, plugins: { "prose@team": { version: "0.1.0", key: "0.1.0", commit: null, enabled: true, source: "path:x", installedAt: "2031-01-01T00:00:00Z" } } }));
    expect(store.listInstalled()).toMatchObject([{ spec: "prose@team", present: false }]);
    expect(store.enabledBundles()).toEqual([]);
  });
});

describe("uninstalling and removing", () => {
  test("uninstall drops the state and the cached bundle, and tells the loader", async () => {
    const { store } = open();
    await store.addMarketplace(folderMarketplace());
    const { installPath } = await store.install("prose@team", { trusted: true });
    store.uninstall("prose@team");
    expect(existsSync(installPath)).toBe(false);
    expect(store.listInstalled()).toEqual([]);
    expect(await codeOf(() => store.uninstall("prose@team"))).toBe(MarketplaceErrorCode.NotFound);
  });

  test("a bundle two scopes use stays cached until the last goes", async () => {
    const { store } = open();
    await store.addMarketplace(folderMarketplace());
    const { installPath } = await store.install("prose@team", { trusted: true, scope: Scope.User });
    await store.install("prose@team", { trusted: true, scope: Scope.Local });
    store.uninstall("prose@team", Scope.User);
    expect(existsSync(installPath)).toBe(true);
    store.uninstall("prose@team", Scope.Local);
    expect(existsSync(installPath)).toBe(false);
  });

  test("a marketplace with something installed cannot be removed; once uninstalled it can", async () => {
    const { store } = open();
    await store.addMarketplace(folderMarketplace());
    await store.install("prose@team", { trusted: true });
    expect(await codeOf(() => store.removeMarketplace("team"))).toBe(MarketplaceErrorCode.InUse);
    store.uninstall("prose@team");
    store.removeMarketplace("team");
    expect(store.listMarketplaces()).toEqual([]);
  });

  test("every change calls onChange", async () => {
    const setup = open();
    await setup.store.addMarketplace(folderMarketplace());
    const before = setup.changes;
    await setup.store.install("prose@team", { trusted: true });
    setup.store.setEnabled("prose@team", false);
    setup.store.uninstall("prose@team");
    expect(setup.changes - before).toBe(3);
  });
});

describe("git sources", () => {
  function remote(version = "1.0.0"): { repo: string; first: string } {
    const repo = temp("mk-repo-");
    bundle(repo, { name: "remote", version, skills: { go: `Version ${version}` } });
    return { repo, first: commitAll(repo, "first") };
  }

  test("a marketplace is cloned into the cache from a git URL, and its plugins are read from it", async () => {
    const market = folderMarketplace();
    commitAll(market);
    const { store, state } = open();
    expect(await store.addMarketplace(fileUrl(market))).toEqual({ name: "team", plugins: 2 });
    expect(store.listMarketplaces()[0]).toMatchObject({ kind: "git" });
    expect(existsSync(join(state, "cache", "marketplaces", "team", ".claude-plugin", "marketplace.json"))).toBe(true);
    expect((await store.install("prose@team", { trusted: true })).version).toBe("0.1.0");
  });

  test("a url source is cloned, and the install records the commit it is at", async () => {
    const { repo, first } = remote();
    const root = catalogue(temp(), "m", [{ name: "remote", source: { source: "url", url: fileUrl(repo) } }]);
    const { store } = open();
    await store.addMarketplace(root);
    const done = await store.install("remote@m", { trusted: true });
    expect(done.commit).toBe(first);
    expect(done.installPath.endsWith(`1.0.0-${first.slice(0, 12)}`)).toBe(true);
    expect(existsSync(join(done.installPath, ".git"))).toBe(false);
  });

  test("a git-subdir source takes one folder of a repository", async () => {
    const repo = temp("mk-repo-");
    bundle(join(repo, "packages", "inner"), { name: "inner", version: "2.0.0", skills: { x: "x" } });
    put(repo, "README.md", "not part of it");
    commitAll(repo);
    const root = catalogue(temp(), "m", [{ name: "inner", source: { source: "git-subdir", url: fileUrl(repo), path: "packages/inner" } }]);
    const { store } = open();
    await store.addMarketplace(root);
    const done = await store.install("inner@m", { trusted: true });
    expect(existsSync(join(done.installPath, ".claude-plugin", "plugin.json"))).toBe(true);
    expect(existsSync(join(done.installPath, "README.md"))).toBe(false);
  });

  test("a pinned sha installs that commit, even when the repository has moved on", async () => {
    const { repo, first } = remote("1.0.0");
    put(repo, ".claude-plugin/plugin.json", JSON.stringify({ name: "remote", version: "2.0.0" }));
    commitAll(repo, "second");
    const root = catalogue(temp(), "m", [{ name: "remote", source: { source: "url", url: fileUrl(repo), sha: first } }]);
    const { store } = open();
    await store.addMarketplace(root);
    expect(await store.install("remote@m", { trusted: true })).toMatchObject({ commit: first, version: "1.0.0" });
  });

  test("a pin that is no commit of the repository is refused", async () => {
    const { repo } = remote();
    const root = catalogue(temp(), "m", [{ name: "remote", source: { source: "url", url: fileUrl(repo), sha: "0123456789abcdef0123456789abcdef01234567" } }]);
    const { store } = open();
    await store.addMarketplace(root);
    expect(await codeOf(() => store.install("remote@m", { trusted: true }))).toBe(MarketplaceErrorCode.GitFailed);
    expect(store.listInstalled()).toEqual([]);
  });

  test("an update follows the repository, removes the old cached version, and a pinned one stays put", async () => {
    const { repo, first } = remote("1.0.0");
    const root = catalogue(temp(), "m", [
      { name: "remote", source: { source: "url", url: fileUrl(repo) } },
    ]);
    const { store } = open();
    await store.addMarketplace(root);
    const old = await store.install("remote@m", { trusted: true });
    expect((await store.update("remote@m", { trusted: true })).changed).toBe(false);
    put(repo, ".claude-plugin/plugin.json", JSON.stringify({ name: "remote", version: "1.1.0" }));
    const second = commitAll(repo, "second");
    const updated = await store.update("remote@m", { trusted: true });
    expect(updated).toMatchObject({ changed: true, version: "1.1.0", commit: second });
    expect(existsSync(old.installPath)).toBe(false);
    expect(existsSync(updated.installPath)).toBe(true);
    expect(first).not.toBe(second);
  });

  test("an update never moves a source pinned with sha", async () => {
    const { repo, first } = remote("1.0.0");
    const root = catalogue(temp(), "m", [{ name: "remote", source: { source: "url", url: fileUrl(repo), sha: first } }]);
    const { store } = open();
    await store.addMarketplace(root);
    await store.install("remote@m", { trusted: true });
    put(repo, ".claude-plugin/plugin.json", JSON.stringify({ name: "remote", version: "3.0.0" }));
    commitAll(repo, "later");
    expect(await store.update("remote@m", { trusted: true })).toMatchObject({ changed: false, commit: first, version: "1.0.0" });
  });

  test("an update needs trust like an install, and an update of what is not installed is refused", async () => {
    const { repo } = remote();
    const root = catalogue(temp(), "m", [{ name: "remote", source: { source: "url", url: fileUrl(repo) } }]);
    const { store } = open();
    await store.addMarketplace(root);
    expect(await codeOf(() => store.update("remote@m", { trusted: true }))).toBe(MarketplaceErrorCode.NotFound);
    await store.install("remote@m", { trusted: true });
    expect(await codeOf(() => store.update("remote@m"))).toBe(MarketplaceErrorCode.NeedsTrust);
  });

  test("updating a git marketplace pulls its new plugins", async () => {
    const market = folderMarketplace();
    commitAll(market);
    const { store } = open();
    await store.addMarketplace(fileUrl(market));
    bundle(join(market, "plugins", "extra"), { name: "extra" });
    catalogue(market, "team", [{ name: "tools", source: "./plugins/tools" }, { name: "prose", source: "./plugins/prose" }, { name: "extra", source: "./plugins/extra" }]);
    commitAll(market, "more");
    expect(await store.updateMarketplace("team")).toEqual({ name: "team", plugins: 3 });
  });
});

describe("a deployment's policy", () => {
  test.each<[what: string, policy: (root: string) => IMarketplacePolicy, allowed: boolean]>([
    ["no policy allows anything", () => ({}), true],
    ["an allowed pattern that matches the plugin's source", (root) => ({ allowedSources: [`path:${root}`, "url:file:///*"] }), true],
    ["an allowed pattern that does not", (root) => ({ allowedSources: [`path:${root}`, "github:acme/*"] }), false],
    ["a blocked pattern wins over an allowed one", (root) => ({ allowedSources: [`path:${root}`, "url:*"], blockedSources: ["url:file:*"] }), false],
  ])("%s", async (_what, policy, allowed) => {
    const repo = temp("mk-repo-");
    bundle(repo, { name: "remote", version: "1.0.0" });
    commitAll(repo);
    const root = catalogue(temp(), "m", [{ name: "remote", source: { source: "url", url: fileUrl(repo) } }]);
    const { store } = open(policy(root));
    await store.addMarketplace(root);
    expect(await codeOf(() => store.install("remote@m", { trusted: true }))).toBe(allowed ? "none" : MarketplaceErrorCode.SourceNotAllowed);
  });

  test("a marketplace itself is checked when it is added", async () => {
    const { store } = open({ allowedSources: ["github:acme/*"] });
    expect(await codeOf(() => store.addMarketplace(folderMarketplace()))).toBe(MarketplaceErrorCode.SourceNotAllowed);
  });
});

describe("the git chain does not block the host", () => {
  test("a timer runs while a slow clone of a marketplace is pending", async () => {
    const state = temp("mk-state-");
    const market = folderMarketplace();
    const slow = async (args: readonly string[]): Promise<string> => {
      await new Promise((done) => setTimeout(done, 50));
      cpSync(market, args[args.length - 1]!, { recursive: true });
      return "";
    };
    const store = new MarketplaceStore({ stateDir: state, project: temp("mk-project-"), git: slow });
    let ticks = 0;
    const timer = setInterval(() => void (ticks += 1), 5);
    try {
      await store.addMarketplace("https://example.invalid/team.git");
    } finally {
      clearInterval(timer);
    }
    expect(ticks).toBeGreaterThan(2);
  });

  test("the default runner maps a failing clone to git_failed", async () => {
    expect(await codeOf(() => runGit(["clone", join(temp("mk-none-"), "missing"), join(temp("mk-into-"), "into")]))).toBe(MarketplaceErrorCode.GitFailed);
  });
});
