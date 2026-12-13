import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { bootHarness } from "@agent-harness/kernel";
import type { IKernel } from "@agent-harness/kernel";
import { SAFE_MODE_ENV, UI_PLUGINS_DIR_ENV, installPlugin, readPlugin, restoreSnapshot, setStatus, snapshotOf } from "@agent-harness/plugin-ui/Store";

// The `ui-plugins` plugin and the plugin Store (docs/specs/UI_PLUGINS_PLAN.md 4.1, 6.4, 6.5): a folder per plugin, a status, an integrity.

const PLUGINS = join(import.meta.dir, "..", "..", "packages", "plugin-ui", "src", "Plugins.ts");
const host = { hostContract: 3, hostVersion: "1.2.0" };
const entry = (plugin: string, label = "Pin"): Record<string, unknown> => ({ id: `${plugin}.pin`, slot: "app.nav.item", order: 1, kind: "link", label, url: "https://example.com" });
const manifest = (id: string, extra: Record<string, unknown> = {}): Record<string, unknown> => ({ id, name: id, version: "1.0.0", contract: 1, manifestVersion: 1, source: "local", entries: [entry(id)], ...extra });
const files = (id: string, extra: Record<string, unknown> = {}): Record<string, string> => ({ "ui.plugin.json": JSON.stringify(manifest(id, extra)) });

let kernel: IKernel | undefined;
let root = "";
let work = "";

beforeEach(() => {
  work = mkdtempSync(join(tmpdir(), "ui-plugins-test-"));
  root = join(work, "plugins");
  mkdirSync(root);
});
afterEach(async () => {
  await kernel?.dispose();
  kernel = undefined;
  delete process.env[SAFE_MODE_ENV];
  delete process.env[UI_PLUGINS_DIR_ENV];
  rmSync(work, { recursive: true, force: true });
});

const install = (id: string, status: "preview" | "active" = "active", extra: Record<string, unknown> = {}) => installPlugin(root, { files: files(id, extra) }, { status, host });
const boot = async (options: Record<string, unknown> = {}): Promise<IKernel> => {
  kernel = await bootHarness({ plugins: [{ id: "Ui-Plugins", module: PLUGINS, options: { directory: root, watch: true, ...options } }] as never });
  return kernel;
};
const ids = (): string[] => kernel!.root.ui.ids().sort();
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

describe("the ui-plugins plugin", () => {
  test("an installed plugin's entries are owner/plugin.entry with origin user", async () => {
    expect(install("acme").ok).toBe(true);
    await boot();
    expect(ids()).toEqual(["ui-plugins/acme.pin"]);
    expect(kernel!.root.ui.list()[0]?.entry).toMatchObject({ origin: "user", status: "active" });
  });

  test("a preview plugin's entries say so", async () => {
    install("acme", "preview");
    await boot();
    expect(kernel!.root.ui.list()[0]?.entry.status).toBe("preview");
  });

  test("a disabled plugin registers nothing and is not refused", async () => {
    install("acme");
    setStatus(root, "acme", "disabled");
    await boot();
    expect(ids()).toEqual([]);
    expect(kernel!.root.ui.refusals()).toEqual([]);
  });

  test("a plugin changed after install fails its integrity and is refused by name", async () => {
    install("acme");
    writeFileSync(join(root, "acme", "ui.plugin.json"), JSON.stringify({ ...manifest("acme"), name: "Changed" }));
    await boot();
    expect(ids()).toEqual([]);
    expect(kernel!.root.ui.refusals().map((refusal) => refusal.message).join()).toContain('plugin "acme": integrity');
  });

  test("safe mode registers nothing", async () => {
    install("acme");
    process.env[SAFE_MODE_ENV] = "1";
    await boot();
    expect(ids()).toEqual([]);
  });

  test("an edit of the folder replaces the entries", async () => {
    install("acme");
    await boot();
    expect(kernel!.root.ui.list()[0]?.entry.manifest["label"]).toBe("Pin");
    installPlugin(root, { files: { "ui.plugin.json": JSON.stringify({ ...manifest("acme", { version: "1.0.1" }), entries: [entry("acme", "Pinned")] }) } }, { status: "active", host });
    await until(() => kernel!.root.ui.list()[0]?.entry.manifest["label"] === "Pinned", "the edited entry");
  });
});

describe("the plugin store", () => {
  const listing = (): string[] => readdirSync(root).sort();

  test("an incompatible plugin is refused and nothing is written", () => {
    const result = install("acme", "active", { contract: 9 });
    expect(result).toMatchObject({ ok: false, refusal: { code: "incompatible", unmet: { contract: { need: 9, have: 3 } } } });
    expect(listing()).toEqual([]);
  });

  test("accept_risk applies to the exact plugin, version and host only", () => {
    const source = { files: files("acme", { contract: 9 }) };
    const risk = { plugin: "acme", version: "1.0.0", host: "1.2.0" };
    expect(installPlugin(root, source, { status: "active", host, acceptRisk: { ...risk, host: "1.3.0" } }).ok).toBe(false);
    expect(listing()).toEqual([]);
    expect(installPlugin(root, source, { status: "active", host, acceptRisk: risk }).ok).toBe(true);
    expect(readPlugin(root, "acme", host).problems).toEqual([]);
    // not inherited by another host version
    expect(readPlugin(root, "acme", { ...host, hostVersion: "1.3.0" }).problems.join()).toContain("contract 9");
  });

  test("a bad manifest lists the problems and keeps the previous version", () => {
    expect(install("acme").ok).toBe(true);
    const before = readFileSync(join(root, "acme", "ui.plugin.json"), "utf8");
    const result = installPlugin(root, { files: { "ui.plugin.json": JSON.stringify({ ...manifest("acme", { version: "2.0.0" }), entries: [{ ...entry("acme"), id: "pin" }] }) } }, { status: "active", host });
    expect(result.ok).toBe(false);
    expect(readFileSync(join(root, "acme", "ui.plugin.json"), "utf8")).toBe(before);
    expect(listing()).toEqual(["acme"]);
  });

  test("a path that leaves the folder is refused", () => {
    expect(installPlugin(root, { files: { ...files("acme"), "../evil.txt": "x" } }, { status: "active", host }).ok).toBe(false);
    expect(existsSync(join(work, "evil.txt"))).toBe(false);
  });
});

describe("a plugin with a module entry", () => {
  const modHost = { hostContract: 5, hostVersion: "1.2.0" };
  const moduleEntry = { id: "acme.m", slot: "app.floating", order: 1, kind: "module", title: "M", entry: "module.js", css: "module.css", requires: { contract: 5 } };
  const moduleFiles = (code = "export default 1;"): Record<string, string> => ({ "ui.plugin.json": JSON.stringify(manifest("acme", { contract: 5, entries: [moduleEntry] })), "module.js": code, "module.css": "a{}" });
  const installModule = (code?: string) => installPlugin(root, { files: moduleFiles(code) }, { status: "active", host: modHost });
  const served = (): { module?: { plugin: string; file: string; css?: string; hash: string } } | undefined => kernel!.root.ui.list()[0]?.entry;

  test("a missing module file is refused by name", () => {
    const { "module.js": _gone, ...rest } = moduleFiles();
    const result = installPlugin(root, { files: rest }, { status: "active", host: modHost });
    expect(result.ok).toBe(false);
    expect(!result.ok && result.problems.join()).toContain('the module file "module.js" is not in the plugin folder');
  });

  test("it registers with a 16 hex hash, and a changed file changes it", async () => {
    expect(installModule("export default 1;").ok).toBe(true);
    await boot({ hostVersion: "1.2.0" });
    const first = served()?.module;
    expect(first).toMatchObject({ plugin: "acme", file: "module.js", css: "module.css" });
    expect(first?.hash).toMatch(/^[0-9a-f]{16}$/);
    await kernel!.dispose();
    expect(installModule("export default 2;").ok).toBe(true);
    await boot({ hostVersion: "1.2.0" });
    expect(served()?.module?.hash).not.toBe(first?.hash);
  });

  test("the module files go through a snapshot and back", () => {
    expect(installModule("export default 3;").ok).toBe(true);
    const snapshot = snapshotOf(join(root, "acme"));
    rmSync(join(root, "acme"), { recursive: true, force: true });
    expect(restoreSnapshot(root, snapshot as never, modHost).ok).toBe(true);
    expect(readFileSync(join(root, "acme", "module.js"), "utf8")).toBe("export default 3;");
  });
});
