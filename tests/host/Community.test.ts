import { afterEach, describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { createHost } from "@agent-harness/host";
import type { IHost } from "@agent-harness/host";
import { CommunityGate } from "@agent-harness/host/methods/CommunityGate";
import { CommunityRuntime, parseGithubUrl } from "@agent-harness/host/methods/Community";
import { AiAgent } from "@agent-harness/agent";
import { StaticAgentSource } from "@agent-harness/sessions/Agents";
import type { FetchLike } from "@agent-harness/plugin-marketplace";

import { ScriptedGenerator, answer } from "../agent/EngineSupport";


const dirs: string[] = [];
const hosts: IHost[] = [];

afterEach(async () => {
  await Promise.all(hosts.splice(0).map((host) => host.dispose()));
  for (const dir of dirs.splice(0)) {
    try {
      rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
    } catch {
    }
  }
});

const REPO = "github:acme/clock";
const API = "https://api.github.com/repos/acme/clock/releases";
const sha = (text: string): string => createHash("sha256").update(text).digest("hex");
const code = (tag: string): string => `export default { name: "clock", apply() { Reflect.set(globalThis, "clockMark", "${tag}"); Reflect.set(globalThis, "clockRun", () => "${tag}"); } };\n`;
const clockRun = (): unknown => (globalThis as { clockRun?: () => unknown }).clockRun?.();

interface IRelease {
  readonly capabilities?: readonly string[];
  readonly source?: string;
  readonly minHostVersion?: string;
}

function releases(table: Record<string, IRelease>, latest: { tag: string }): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [tag, release] of Object.entries(table)) {
    const manifest = { id: "clock", title: "Clock", description: "Shows the time", version: tag, entry: "index.js", repo: REPO, capabilities: release.capabilities ?? ["turn_tools"], ...(release.minHostVersion === undefined ? {} : { min_host_version: release.minHostVersion }) };
    const answerOf = { tag_name: tag, assets: ["plugin.json", "index.js"].map((name) => ({ name, browser_download_url: `https://dl/${tag}/${name}` })) };
    out[`${API}/tags/${tag}`] = JSON.stringify(answerOf);
    out[`https://dl/${tag}/plugin.json`] = JSON.stringify(manifest);
    out[`https://dl/${tag}/index.js`] = release.source ?? code(tag);
  }
  out[`${API}/latest`] = out[`${API}/tags/${latest.tag}`] ?? "";
  return out;
}

const fetchOf =
  (tableOf: () => Record<string, string>): FetchLike =>
  async (url) => {
    const found = tableOf()[url];
    const bytes = new TextEncoder().encode(found ?? "");
    return {
      ok: found !== undefined,
      status: found === undefined ? 404 : 200,
      arrayBuffer: async () => bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer,
      json: async () => JSON.parse(found ?? "null"),
    };
  };

interface IWorld {
  readonly base: string;
  readonly overrides: string;
  readonly stateDir: string;
  readonly latest: { tag: string };
  readonly table: Record<string, IRelease>;
  host: IHost;
}

const world = (): IWorld => {
  const base = mkdtempSync(join(tmpdir(), "host-community-"));
  dirs.push(base);
  const catalogue = join(base, "catalogue");
  mkdirSync(catalogue, { recursive: true });
  writeFileSync(join(catalogue, "community-plugins.json"), JSON.stringify([{ id: "clock", title: "Clock", author: "acme", description: "Shows the time", repo: "acme/clock" }]));
  return { base, overrides: join(base, "plugin-overrides.json"), stateDir: join(base, "plugins"), latest: { tag: "v1" }, table: { v1: {} }, host: undefined as never };
};

async function open(w: IWorld, extra: { safeMode?: boolean } = {}): Promise<IHost> {
  const slash = w.base.replaceAll("\\", "/");
  const host = await createHost({
    plugins: [
      { id: "clock-time", module: "@agent-harness/plugin-clock/Manual", options: { start: "2031-05-06T07:08:09Z" } },
      { id: "storage", module: "@agent-harness/plugin-storage/Storage", options: { url: `libsql:${slash}/host-${Math.random().toString(36).slice(2)}.db` } },
      { id: "fake", module: "@agent-harness/plugin-providers/Fake", options: { replies: ["unused"] } },
      { id: "own", module: "@agent-harness/plugin-harnesses/AgentHarness" },
      { id: "router", module: "@agent-harness/plugin-harnesses/Router" },
      { id: "marketplace", module: "@agent-harness/plugin-marketplace/Marketplace", options: { stateDir: w.stateDir, fetch: fetchOf(() => releases(w.table, w.latest)) } },
    ] as never,
    agents: new StaticAgentSource((_session, _config, commit) => new AiAgent("agent", { model: "test:m", client: new ScriptedGenerator(answer("done")), commit })),
    pluginOverrides: w.overrides,
    communityCatalogue: join(w.base, "catalogue"),
    ...(extra.safeMode === undefined ? {} : { safeMode: extra.safeMode }),
    polling: { cancelSeconds: 0.05, heartbeatSeconds: 0.05 },
    loops: { recovery: false },
  });
  hosts.push(host);
  w.host = host;
  return host;
}

const caller = { id: "ann" } as never;
const allow = (host: IHost) => host.communityGateSet({ caller, gate: CommunityGate.Allowed });
const clock = (host: IHost) => host.kernel.snapshot().plugins.find((plugin) => plugin.id === "clock");
const codeOf = async (work: () => unknown): Promise<string | undefined> => {
  try {
    await work();
  } catch (error) {
    return (error as { code?: string }).code;
  }
  return undefined;
};

async function installed(host: IHost): Promise<void> {
  await allow(host);
  await host.communityInstall({ id: "clock", trusted: true });
  await host.marketplaceSetEnabled({ ref: "clock@community", enabled: true });
}

describe("the catalogue runtime", () => {
  const entry = { id: "clock", title: "Clock", author: "acme", description: "", repo: REPO, category: "" } as never;

  test("a slow read leaves the event loop free and is cached on success only", async () => {
    const runtime = new CommunityRuntime(undefined, "somewhere");
    let reads = 0;
    const slow = async (): Promise<never[]> => {
      reads += 1;
      await new Promise((resolve) => setTimeout(resolve, 100));
      return [entry];
    };
    let ticked = false;
    setTimeout(() => {
      ticked = true;
    }, 10);
    const first = runtime.readCatalogue(slow, false);
    expect(ticked).toBe(false);
    expect(await first).toHaveLength(1);
    expect(ticked).toBe(true);
    await runtime.readCatalogue(slow, false);
    expect(reads).toBe(1);
    const failing = new CommunityRuntime(undefined, "somewhere");
    await expect(failing.readCatalogue(async () => { throw new Error("offline"); }, false)).rejects.toThrow("offline");
    expect(await failing.readCatalogue(slow, false)).toHaveLength(1);
  });
});

describe("the catalogue", () => {
  test("lists entries with the install state, and filters by query", async () => {
    const w = world();
    const host = await open(w);
    const before = (await host.communityCatalogueList({}));
    expect(before.gate).toBe(CommunityGate.Restricted);
    expect(before.items).toEqual([expect.objectContaining({ id: "clock", repo: "github:acme/clock", installed: false, updateAvailable: false, state: "available", actions: ["install"] })]);
    expect((await host.communityCatalogueList({ query: "nothing-like-this" })).items).toEqual([]);
    expect((await host.communityCatalogueList({ query: "TIME" })).items).toHaveLength(1);
    await installed(host);
    expect((await host.communityCatalogueList({})).items[0]).toMatchObject({ installed: true, version: "v1", enabled: true, state: "enabled", updateAvailable: false });
    w.table["v2"] = {};
    w.latest.tag = "v2";
    await host.communityUpdateCheck({ id: "clock" });
    expect((await host.communityCatalogueList({})).items[0]).toMatchObject({ updateAvailable: true, state: "update_available", actions: ["update", "disable", "remove"] });
  });
});

describe("install", () => {
  test("without trusted it asks and keeps nothing; with trusted it is kept and off", async () => {
    const w = world();
    const host = await open(w);
    await allow(host);
    const asked = await host.communityInstall({ id: "clock" });
    expect(asked).toMatchObject({ state: "available", changed: false, needsTrust: { version: "v1", repo: REPO, sha256: sha(code("v1")), capabilities: ["turn_tools"], hashChanged: false } });
    expect(existsSync(join(w.stateDir, "installed.json"))).toBe(false);
    const done = await host.communityInstall({ id: "clock", trusted: true });
    expect(done).toMatchObject({ state: "installed_disabled", changed: true, needsTrust: null, actions: ["enable", "remove"] });
    expect(clock(host)).toBeUndefined();
  });

  test("enabling mounts it with source marketplace: trust marketplace, capabilities closed", async () => {
    const w = world();
    const host = await open(w);
    await installed(host);
    expect(clock(host)).toMatchObject({ trust: "marketplace", status: "active" });
    expect(host.kernel.pluginRows().find((row) => row.id === "clock")?.source).toBe("marketplace");
  });

  test("a hash that is not the approved one is refused", async () => {
    const w = world();
    const host = await open(w);
    await allow(host);
    expect(await codeOf(() => host.communityInstall({ id: "clock", trusted: true, sha256: sha("other") }))).toBe("marketplace_hash_mismatch");
    expect((await host.communityCatalogueList({})).items[0]).toMatchObject({ installed: false, state: "failed", actions: ["retry"] });
  });

  test("an id the catalogue does not list is not found", async () => {
    const host = await open(world());
    await allow(host);
    expect(await codeOf(() => host.communityInstall({ id: "none", trusted: true }))).toBe("marketplace_not_found");
  });
});

describe("update", () => {
  test.each([
    ["a new JS file", { v2: {} }, { hashChanged: true, capabilitiesChanged: false }],
    ["a new capability set", { v2: { source: code("v1"), capabilities: ["turn_tools", "hooks_gate"] } }, { hashChanged: false, capabilitiesChanged: true }],
  ] as const)("%s needs a new approval, then remounts", async (_name, next, change) => {
    const w = world();
    const host = await open(w);
    await installed(host);
    Object.assign(w.table, next);
    w.latest.tag = "v2";
    await host.communityUpdateCheck({ id: "clock" });
    const asked = await host.communityUpdate({ id: "clock" });
    expect(asked).toMatchObject({ state: "update_available", changed: false, needsTrust: { version: "v2", ...change } });
    const done = await host.communityUpdate({ id: "clock", trusted: true });
    expect(done).toMatchObject({ state: "enabled", changed: true });
    expect(clock(host)?.status).toBe("active");
    expect((await host.communityCatalogueList({})).items[0]?.version).toBe("v2");
  });

  test("a stale update call is ignored", async () => {
    const w = world();
    const host = await open(w);
    await installed(host);
    expect(await host.communityUpdate({ id: "clock", trusted: true })).toMatchObject({ state: "enabled", changed: false });
  });

  test("a replacement that fails at activation keeps the previous cache, record, enabled state and live plugin", async () => {
    const w = world();
    const host = await open(w);
    await installed(host);
    const before = clock(host);
    expect(before).toMatchObject({ status: "active", trust: "marketplace" });
    const previousEntry = before!.module;
    const readVersion = () => (JSON.parse(readFileSync(join(w.stateDir, "installed.json"), "utf8")) as { plugins: Record<string, { version: string; enabled: boolean; entry: string }> }).plugins["clock@community"]!;
    expect(readVersion()).toMatchObject({ version: "v1", enabled: true, entry: previousEntry });

    // v2 loads but throws during apply: the kernel's replacement must not stay active.
    w.table["v2"] = { source: 'export default { name: "clock", apply() { throw new Error("v2 boom"); } };\n' };
    w.latest.tag = "v2";
    expect(await codeOf(() => host.communityUpdate({ id: "clock", trusted: true }))).toBe("marketplace_update_failed");
    expect(readVersion()).toMatchObject({ version: "v1", enabled: true, entry: previousEntry });
    expect(readFileSync(previousEntry, "utf8")).toContain('"v1"');
    expect(existsSync(join(w.stateDir, "cache", "engine", "clock", "v2"))).toBe(false);
    expect(clock(host)).toMatchObject({ status: "active", trust: "marketplace", module: previousEntry });
    expect((clock(host) as { error?: string } | undefined)?.error).toBeUndefined();
  });

  test("a same-version rebuild with a new hash that fails at activation restores old bytes, enabled record and live command", async () => {
    const w = world();
    const host = await open(w);
    await installed(host);
    const before = clock(host);
    expect(before).toMatchObject({ status: "active", trust: "marketplace" });
    const entry = before!.module;
    const oldBytes = readFileSync(entry, "utf8");
    type IRecord = { version: string; enabled: boolean; entry: string; assetSha256: string };
    const record = () => (JSON.parse(readFileSync(join(w.stateDir, "installed.json"), "utf8")) as { plugins: Record<string, IRecord> }).plugins["clock@community"]!;
    const oldRecord = { ...record() };
    expect(oldRecord).toMatchObject({ version: "v1", enabled: true, entry, assetSha256: sha(code("v1")) });
    expect(clockRun()).toBe("v1");

    // Same version, rebuilt bytes with a different hash: the new apply changes the command and throws.
    w.table["v1"] = { source: 'export default { name: "clock", apply() { Reflect.set(globalThis, "clockRun", () => "broken"); throw new Error("rebuilt v1 boom"); } };\n' };
    w.latest.tag = "v1";
    expect(await codeOf(() => host.communityUpdate({ id: "clock", trusted: true }))).toBe("marketplace_update_failed");

    expect(readFileSync(entry, "utf8")).toBe(oldBytes);
    expect(record()).toEqual(oldRecord);
    expect(clock(host)).toMatchObject({ status: "active", trust: "marketplace", module: entry });
    expect((clock(host) as { error?: string } | undefined)?.error).toBeUndefined();
    expect(clockRun()).toBe("v1");
  });

  test("a failed replacement reports when the previous plugin cannot be restored", async () => {
    const w = world();
    const host = await open(w);
    await allow(host);
    const fragile = 'const count = (Reflect.get(globalThis, "clockApplies") ?? 0) + 1; Reflect.set(globalThis, "clockApplies", count); export default { name: "clock", apply() { if (count > 1) throw new Error("old plugin cannot remount"); } };\n';
    w.table["v1"] = { source: fragile };
    w.latest.tag = "v1";
    await host.communityInstall({ id: "clock", trusted: true });
    await host.marketplaceSetEnabled({ ref: "clock@community", enabled: true });
    expect(clock(host)).toMatchObject({ status: "active" });
    const entry = clock(host)!.module;
    w.table["v1"] = { source: 'export default { name: "clock", apply() { throw new Error("rebuilt v1 boom"); } };\n' };
    let failure: { code?: string; message?: string } | undefined;
    try {
      await host.communityUpdate({ id: "clock", trusted: true });
    } catch (error) {
      failure = error as { code?: string; message?: string };
    }
    expect(failure?.code).toBe("marketplace_update_failed");
    expect(failure?.message).toContain("rebuilt v1 boom");
    expect(failure?.message).toContain("old plugin cannot remount");
    expect(readFileSync(entry, "utf8")).toContain("old plugin cannot remount");
    const rec = (JSON.parse(readFileSync(join(w.stateDir, "installed.json"), "utf8")) as { plugins: Record<string, { enabled: boolean; assetSha256: string }> }).plugins["clock@community"]!;
    expect(rec).toMatchObject({ enabled: true, assetSha256: sha(fragile) });
    expect(clock(host)?.status).toBe("failed");
    Reflect.deleteProperty(globalThis, "clockApplies");
  });

  test("a manifest min_host_version the host cannot meet is refused before any change", async () => {
    const w = world();
    w.table["bad"] = { source: 'export default { name: "clock", apply() {} };\n', minHostVersion: "99.0.0" };
    w.latest.tag = "bad";
    const host = await open(w);
    await allow(host);
    expect(await codeOf(() => host.communityInstall({ id: "clock", trusted: true }))).toBe("marketplace_invalid");
    expect((await host.communityCatalogueList({})).items[0]).toMatchObject({ installed: false, state: "failed" });
    expect(existsSync(join(w.stateDir, "cache", "engine", "clock", "bad"))).toBe(false);
  });
});

describe("the gate", () => {
  test("restricted is the default: install, enable and update are refused", async () => {
    const w = world();
    const host = await open(w);
    expect(host.communityGateGet()).toEqual({ gate: CommunityGate.Restricted });
    expect(await codeOf(() => host.communityInstall({ id: "clock", trusted: true }))).toBe("community_restricted");
    expect(await codeOf(() => host.communityUpdate({ id: "clock", trusted: true }))).toBe("community_restricted");
    await installed(host);
    await host.communityGateSet({ caller, gate: CommunityGate.Restricted });
    expect(await codeOf(() => host.marketplaceSetEnabled({ ref: "clock@community", enabled: true }))).toBe("community_restricted");
  });

  test("restricted unmounts the community plugins, allowed mounts the enabled ones", async () => {
    const w = world();
    const host = await open(w);
    await installed(host);
    expect(clock(host)).toBeDefined();
    await host.communityGateSet({ caller, gate: CommunityGate.Restricted });
    expect(clock(host)).toBeUndefined();
    expect((await host.communityCatalogueList({})).items[0]?.enabled).toBe(true);
    await allow(host);
    expect(clock(host)?.trust).toBe("marketplace");
  });

  test("the choice is kept beside the overrides file and recorded in the audit trail", async () => {
    const w = world();
    const host = await open(w);
    await allow(host);
    expect(JSON.parse(readFileSync(join(w.base, "community-gate.json"), "utf8"))).toMatchObject({ gate: "allowed" });
    await host.pluginAudit.flush();
    const events = (await (await host.bus()).read(["**"], 0, 100)).events.filter((event) => (event.data as { kind?: string }).kind === "community_gate");
    expect(events).toHaveLength(1);
  });
});

describe("what always wins over allowed", () => {
  test("the global kill: an enabled plugin does not mount", async () => {
    const w = world();
    const host = await open(w);
    await allow(host);
    await host.communityInstall({ id: "clock", trusted: true });
    await host.setGlobalKill(true, "ann");
    await host.marketplaceSetEnabled({ ref: "clock@community", enabled: true });
    expect(clock(host)).toBeUndefined();
    expect((await host.communityCatalogueList({})).items[0]).toMatchObject({ enabled: true });
  });

  test("safe mode: a booted host mounts no community plugin, though the gate is allowed and the plugin is on", async () => {
    const w = world();
    await installed(await open(w));
    await w.host.dispose();
    const normal = await open(w);
    expect(clock(normal)?.trust).toBe("marketplace");
    await normal.dispose();
    const safe = await open(w, { safeMode: true });
    expect(clock(safe)).toBeUndefined();
  });
});

describe("the state", () => {
  test("the row is not written to the overrides file, and enable and disable persist in the install state", async () => {
    const w = world();
    const host = await open(w);
    await installed(host);
    const record = () => (JSON.parse(readFileSync(join(w.stateDir, "installed.json"), "utf8")) as { plugins: Record<string, { enabled: boolean; type: string }> }).plugins["clock@community"];
    expect(record()).toMatchObject({ enabled: true, type: "engine" });
    expect(existsSync(w.overrides) ? readFileSync(w.overrides, "utf8") : "").not.toContain("clock");
    await host.marketplaceSetEnabled({ ref: "clock@community", enabled: false });
    expect(record()?.enabled).toBe(false);
    expect(clock(host)).toBeUndefined();
    expect(await host.marketplaceSetEnabled({ ref: "clock@community", enabled: false })).toMatchObject({ changed: false });
  });

  test("uninstall unmounts, deletes the record and the files, and works while restricted", async () => {
    const w = world();
    const host = await open(w);
    await installed(host);
    await host.communityGateSet({ caller, gate: CommunityGate.Restricted });
    expect(await host.communityUninstall({ id: "clock" })).toMatchObject({ state: "available", changed: true });
    expect(existsSync(join(w.stateDir, "cache", "engine", "clock"))).toBe(false);
    expect((await host.communityCatalogueList({})).items[0]).toMatchObject({ installed: false, state: "available" });
  });
});

describe("add from a GitHub URL", () => {
  test.each([
    ["https://github.com/acme/clock", REPO],
    ["https://www.github.com/acme/clock.git", REPO],
    ["https://github.com/acme/clock/", REPO],
    ["github:acme/clock", REPO],
    ["acme/clock", REPO],
    ["  acme/clock  ", REPO],
  ])("parses %s", (url, repo) => {
    expect(parseGithubUrl(url)).toBe(repo);
  });

  test.each(["https://gitlab.com/acme/clock", "http://github.com/acme/clock", "https://github.com/acme", "acme", "", "acme/clock/extra", "../clock", "github:acme/.."])("refuses %p with invalid_input", async (url) => {
    expect(await codeOf(() => parseGithubUrl(url))).toBe("invalid_input");
  });

  test("a restricted gate refuses it", async () => {
    const host = await open(world());
    expect(await codeOf(() => host.communityAddUrl({ url: "acme/clock", trusted: true }))).toBe("community_restricted");
  });

  test("a bad URL is refused before anything is fetched", async () => {
    const host = await open(world());
    await allow(host);
    expect(await codeOf(() => host.communityAddUrl({ url: "https://example.com/acme/clock" }))).toBe("invalid_input");
  });

  test("without trusted it asks and keeps nothing; with trusted it is kept, off, and recorded from the repo", async () => {
    const w = world();
    const host = await open(w);
    await allow(host);
    const asked = await host.communityAddUrl({ url: "https://github.com/acme/clock" });
    expect(asked).toMatchObject({ id: "clock", state: "available", changed: false, needsTrust: { version: "v1", repo: REPO, sha256: sha(code("v1")), capabilities: ["turn_tools"] } });
    expect(existsSync(join(w.stateDir, "installed.json"))).toBe(false);
    const done = await host.communityAddUrl({ url: "https://github.com/acme/clock", trusted: true, sha256: sha(code("v1")) });
    expect(done).toMatchObject({ id: "clock", state: "installed_disabled", changed: true, needsTrust: null });
    expect(clock(host)).toBeUndefined();
    const record = (JSON.parse(readFileSync(join(w.stateDir, "installed.json"), "utf8")) as { plugins: Record<string, { source: string; enabled: boolean }> }).plugins["clock@community"];
    expect(record).toMatchObject({ source: REPO, enabled: false });
    await host.marketplaceSetEnabled({ ref: "clock@community", enabled: true });
    expect(clock(host)).toMatchObject({ trust: "marketplace", status: "active" });
  });

  test("a hash that is not the approved one is refused", async () => {
    const host = await open(world());
    await allow(host);
    expect(await codeOf(() => host.communityAddUrl({ url: "acme/clock", trusted: true, sha256: sha("other") }))).toBe("marketplace_hash_mismatch");
  });
});
