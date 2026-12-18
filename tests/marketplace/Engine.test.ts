import { afterEach, describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

import { EngineInstaller, EngineStatus, communitySpec, parseCommunityCatalogue } from "../../packages/plugin-marketplace/src/Engine";
import { MarketplaceErrorCode, MarketplaceStore } from "../../packages/plugin-marketplace/src/Store";
import type { FetchLike } from "../../packages/plugin-marketplace/src/Store";
import { cleanTemp, put, temp } from "./Support";

afterEach(cleanTemp);

const REPO = "github:acme/clock";
const API = "https://api.github.com/repos/acme/clock/releases";
const sha = (text: string): string => createHash("sha256").update(text).digest("hex");

interface IRelease {
  tag?: string;
  manifest?: Record<string, unknown> | string;
  entry?: string;
  extra?: string[];
}

/** A fake release: the API answer and the asset bodies, served from a table. No network. */
function table(releases: Record<string, IRelease>, latest: string): Record<string, { status: number; body: unknown }> {
  const out: Record<string, { status: number; body: unknown }> = {};
  const add = (key: string, tag: string, release: IRelease): void => {
    const names = ["plugin.json", "index.js", ...(release.extra ?? [])];
    out[`${API}/${key}`] = { status: 200, body: { tag_name: tag, assets: names.map((name) => ({ name, browser_download_url: `https://dl/${tag}/${name}` })) } };
    const manifest = release.manifest ?? { id: "clock", title: "Clock", description: "Shows the time", version: tag, entry: "index.js", repo: REPO, capabilities: ["turn_tools"] };
    out[`https://dl/${tag}/plugin.json`] = { status: 200, body: typeof manifest === "string" ? manifest : JSON.stringify(manifest) };
    out[`https://dl/${tag}/index.js`] = { status: 200, body: release.entry ?? `export default "${tag}";` };
    for (const name of release.extra ?? []) {
      out[`https://dl/${tag}/${name}`] = { status: 200, body: "{}" };
    }
  };
  for (const [tag, release] of Object.entries(releases)) {
    add(`tags/${tag}`, tag, release);
    if (tag === latest) {
      add("latest", tag, release);
    }
  }
  return out;
}

const fetchOf =
  (answers: Record<string, { status: number; body: unknown }>): FetchLike =>
  async (url) => {
    const found = answers[url] ?? { status: 404, body: "" };
    const bytes = typeof found.body === "string" ? new TextEncoder().encode(found.body) : new TextEncoder().encode(JSON.stringify(found.body));
    return {
      ok: found.status >= 200 && found.status < 300,
      status: found.status,
      arrayBuffer: async () => bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer,
      json: async () => found.body,
    };
  };

function setup(answers: Record<string, { status: number; body: unknown }>): { store: MarketplaceStore; engine: EngineInstaller; stateDir: string } {
  const stateDir = temp();
  const store = new MarketplaceStore({ stateDir, fetch: fetchOf(answers) });
  return { store, engine: new EngineInstaller(store), stateDir };
}

const code = async (run: Promise<unknown>): Promise<string | undefined> => {
  try {
    await run;
  } catch (error) {
    return (error as { code?: string }).code;
  }
  return undefined;
};

describe("engine installer: inspect", () => {
  test("reads the latest release: id, version, capabilities, entry hash, files", async () => {
    const { engine } = setup(table({ "v1": {} }, "v1"));
    expect(await engine.inspect(REPO)).toEqual({
      id: "clock",
      title: "Clock",
      description: "Shows the time",
      version: "v1",
      repo: REPO,
      capabilities: ["turn_tools"],
      entry: "index.js",
      sha256: sha('export default "v1";'),
      files: ["plugin.json", "index.js"],
    });
  });

  test("reads a given tag", async () => {
    const { engine } = setup(table({ v1: {}, v2: {} }, "v2"));
    expect((await engine.inspect(REPO, "v1")).version).toBe("v1");
  });
});

describe("engine installer: install", () => {
  test("without approval it asks; with it, it writes the cache and the state (off)", async () => {
    const { engine, store, stateDir } = setup(table({ v1: {} }, "v1"));
    expect((await engine.install(REPO)).status).toBe(EngineStatus.NeedsApproval);
    expect(store.listEngine()).toEqual([]);
    const done = await engine.install(REPO, { trusted: true, expectedId: "clock" });
    expect(done.status).toBe(EngineStatus.Installed);
    const entry = join(stateDir, "cache", "engine", "clock", "v1", "index.js");
    expect(readFileSync(entry, "utf8")).toBe('export default "v1";');
    const [one] = store.listEngine();
    expect(one).toMatchObject({ spec: communitySpec("clock"), type: "engine", enabled: false, present: true, entry, assetSha256: sha('export default "v1";'), approvedCapabilities: ["turn_tools"] });
    expect(store.enabledBundles()).toEqual([]);
  });

  test("the state owns enabled", async () => {
    const { engine, store } = setup(table({ v1: {} }, "v1"));
    await engine.install(REPO, { trusted: true });
    store.setEnabled(communitySpec("clock"), true);
    expect(store.listEngine()[0]?.enabled).toBe(true);
  });

  test("a hash that is not the pinned one is refused and nothing is written", async () => {
    const { engine, store, stateDir } = setup(table({ v1: {} }, "v1"));
    expect(await code(engine.install(REPO, { trusted: true, expectedSha256: sha("other") }))).toBe(MarketplaceErrorCode.HashMismatch);
    expect(store.listEngine()).toEqual([]);
    expect(existsSync(join(stateDir, "cache", "engine"))).toBe(false);
  });

  test("the same release again is up to date", async () => {
    const { engine } = setup(table({ v1: {} }, "v1"));
    await engine.install(REPO, { trusted: true });
    expect((await engine.install(REPO, { trusted: true })).status).toBe(EngineStatus.UpToDate);
  });
});

describe("engine installer: update", () => {
  test.each([
    ["a new version with a new hash", { v2: {} }, true, false],
    ["a new capability set", { v2: { manifest: { id: "clock", title: "Clock", description: "d", version: "v2", entry: "index.js", capabilities: ["turn_tools", "hooks_gate"] }, entry: 'export default "v1";' } }, false, true],
  ] as const)("%s needs a new approval", async (_name, next, hashChanged, capabilitiesChanged) => {
    // v1 is the latest release first; v2 replaces it after the install
    const answers = table({ v1: {} }, "v1");
    const { engine: installer } = setup(answers);
    await installer.install(REPO, { trusted: true });
    Object.assign(answers, table(next as Record<string, IRelease>, "v2"));
    const outcome = await installer.update("clock");
    expect(outcome.status).toBe(EngineStatus.NeedsApproval);
    if (outcome.status === EngineStatus.NeedsApproval) {
      expect(outcome.change.hashChanged).toBe(hashChanged);
      expect(outcome.change.capabilitiesChanged).toBe(capabilitiesChanged);
    }
    expect(installer.listEngine()[0]?.version).toBe("v1");
    expect((await installer.update("clock", { trusted: true })).status).toBe(EngineStatus.Installed);
    expect(installer.listEngine()[0]?.version).toBe("v2");
  });

  test("checkUpdate tells that a newer release exists", async () => {
    const answers = table({ v1: {} }, "v1");
    const { engine } = setup(answers);
    await engine.install(REPO, { trusted: true });
    expect((await engine.checkUpdate("clock")).updateAvailable).toBe(false);
    Object.assign(answers, table({ v2: {} }, "v2"));
    expect((await engine.checkUpdate("clock")).updateAvailable).toBe(true);
  });

  test("uninstall removes the state and the files", async () => {
    const { engine, store, stateDir } = setup(table({ v1: {} }, "v1"));
    await engine.install(REPO, { trusted: true });
    engine.uninstall("clock");
    expect(store.listEngine()).toEqual([]);
    expect(existsSync(join(stateDir, "cache", "engine", "clock"))).toBe(false);
  });
});

describe("engine installer: refusals", () => {
  const bad: readonly [string, IRelease][] = [
    ["a manifest that is not JSON", { manifest: "{nope" }],
    ["a manifest with a trust field", { manifest: { id: "clock", title: "Clock", description: "d", version: "v1", entry: "index.js", trust: "core" } }],
    ["no entry", { manifest: { id: "clock", title: "Clock", description: "d", version: "v1" } }],
    ["an entry in a folder", { manifest: { id: "clock", title: "Clock", description: "d", version: "v1", entry: "dist/index.js" } }],
    ["an entry that is not JS", { manifest: { id: "clock", title: "Clock", description: "d", version: "v1", entry: "index.ts" } }],
    ["a package.json in the release", { extra: ["package.json"] }],
    ["another repo in the manifest", { manifest: { id: "clock", title: "Clock", description: "d", version: "v1", entry: "index.js", repo: "github:evil/clock" } }],
  ];
  test.each(bad)("%s is manifest_invalid", async (_name, release) => {
    const { engine } = setup(table({ v1: release }, "v1"));
    expect(await code(engine.install(REPO, { trusted: true }))).toBe(MarketplaceErrorCode.ManifestInvalid);
  });

  test("an id that is not the catalogue's is manifest_invalid", async () => {
    const { engine } = setup(table({ v1: {} }, "v1"));
    expect(await code(engine.inspect(REPO, undefined, "other"))).toBe(MarketplaceErrorCode.ManifestInvalid);
  });

  test("a rate limit is release_failed and says so", async () => {
    const { engine } = setup({ [`${API}/latest`]: { status: 403, body: {} } });
    try {
      await engine.inspect(REPO);
      throw new Error("no error");
    } catch (error) {
      expect((error as { code: string }).code).toBe(MarketplaceErrorCode.ReleaseFailed);
      expect((error as Error).message).toContain("rate limit");
    }
  });

  test("a missing release and a thrown fetch are release_failed", async () => {
    const { engine } = setup({});
    expect(await code(engine.inspect(REPO))).toBe(MarketplaceErrorCode.ReleaseFailed);
    const throwing = new EngineInstaller(new MarketplaceStore({ stateDir: temp(), fetch: async () => Promise.reject(new Error("offline")) }));
    expect(await code(throwing.inspect(REPO))).toBe(MarketplaceErrorCode.ReleaseFailed);
  });
});

describe("community catalogue", () => {
  const entry = { id: "clock", title: "Clock", author: "Ada", description: "Shows the time", repo: "acme/clock", category: "other" };

  test("parses a list or a plugins object and normalises the repo", () => {
    const expected = [{ ...entry, repo: "github:acme/clock" }];
    expect(parseCommunityCatalogue(JSON.stringify([entry]))).toEqual(expected);
    expect(parseCommunityCatalogue(JSON.stringify({ plugins: [entry] }))).toEqual(expected);
  });

  test.each([
    ["not JSON", "{"],
    ["a bad id", JSON.stringify([{ ...entry, id: "Bad Id" }])],
    ["a bad repo", JSON.stringify([{ ...entry, repo: "nope" }])],
    ["a bad category", JSON.stringify([{ ...entry, category: "x" }])],
    ["a duplicate id", JSON.stringify([entry, entry])],
  ])("refuses %s", (_name, text) => {
    expect(() => parseCommunityCatalogue(text)).toThrow();
  });

  test("reads community-plugins.json of a folder", () => {
    const folder = temp();
    put(folder, "community-plugins.json", JSON.stringify([entry]));
    const { engine } = setup({});
    expect(engine.catalogue(folder).map((one) => one.id)).toEqual(["clock"]);
  });

  test("a folder without the file is refused", () => {
    const { engine } = setup({});
    expect(() => engine.catalogue(temp())).toThrow();
  });
});
