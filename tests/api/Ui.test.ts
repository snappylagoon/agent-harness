import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { HARNESS_PREFIX } from "@agent-harness/protocol";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { HOST_STREAMS } from "@agent-harness/api/Bindings";
import type { CallContext } from "@agent-harness/api/Context";
import { UI_PLUGINS_DIR_ENV } from "@agent-harness/plugin-ui/Store";

import * as uiFixture from "../kernel/fixtures/UiPlugin";
import { createClient } from "@agent-harness/client-sdk/index";

import { ANN, call, cleanup, startServer } from "./Support";
import type { Running } from "./Support";

// `ui.contributions.list` over a real server (docs/specs/UI_SLOTS.md): what a plugin registers is served as the manifest was written, the
// token's scopes and the manifest contract filter it, and a plugin reload changes what the next call returns. This is the whole server
// path the desktop app reads: kernel registry, host, REST binding, the SDK.

// The fixture is handed to the host as a held module: a held module is `bundled` and keeps its power (a path module is `user` and has no grant).
const FIXTURE = "ui-fixture";
const HELD = { [FIXTURE]: uiFixture };
const pin = (label: string, extra: Record<string, unknown> = {}): Record<string, unknown> => ({
  slot: "chat.turn.assistant.actions",
  order: 10,
  kind: "button",
  label,
  when: { session_type: "chat" },
  action: { type: "command", name: "pin", args: { turn: "${turn.id}" } },
  ...extra,
});

let running: Running;
beforeAll(async () => {
  running = await startServer({ modules: HELD });
  await running.host.kernel.mount({
    id: "acme",
    module: FIXTURE,
    options: {
      entries: {
        pin: pin("Pin"),
        runs: pin("Runs only", { requires: { scope: ["turns:run"] } }),
        later: pin("From the future", { requires: { contract: 9 } }),
      },
    },
  } as never);
});
afterAll(cleanup);

const list = async (token?: string) => (await call(running, "GET", `${HARNESS_PREFIX}/ui/contributions`, token === undefined ? {} : { token })).json.data;
const labels = (data: { items: { entry: { label: string } }[] }): string[] => data.items.map((item) => item.entry.label).sort();

describe("ui.contributions.list", () => {
  test("serves what a plugin registered, keys as the manifest spelled them, and the contract", async () => {
    const data = await list();
    expect(data.contract).toBe(8);
    expect(Number.isInteger(data.revision)).toBe(true);
    const item = data.items.find((one: { id: string }) => one.id === "acme/pin");
    expect(item).toMatchObject({ id: "acme/pin", owner: "acme", entry: { slot: "chat.turn.assistant.actions", when: { session_type: "chat" }, action: { type: "command", name: "pin", args: { turn: "${turn.id}" } } } });
  });

  test("a module entry is served with its descriptor next to the entry", async () => {
    const module = { plugin: "mods", file: "module.js", hash: "0123456789abcdef" };
    const entry = { slot: "app.floating", order: 1, kind: "module", title: "Mod", entry: "module.js", requires: { contract: 5 } };
    await running.host.kernel.mount({ id: "mods", module: FIXTURE, options: { entries: { m: entry }, modules: { m: module } } } as never);
    const item = (await list()).items.find((one: { id: string }) => one.id === "mods/m");
    expect(item).toMatchObject({ entry: { kind: "module", entry: "module.js" }, module });
    await running.host.kernel.unmount("mods");
  });

  test("an entry for a newer contract is left out", async () => {
    expect(labels(await list())).not.toContain("From the future");
  });

  test("an entry that names a scope is served only to a token that holds it", async () => {
    expect(labels(await list("agha_ann_secret"))).toContain("Runs only");
    expect(labels(await list("agha_reader_secret"))).not.toContain("Runs only");
    expect(labels(await list("agha_reader_secret"))).toContain("Pin");
  });

  test("the SDK reaches it and keeps the manifest's keys", async () => {
    const client = createClient({ baseUrl: running.url, token: "agha_ann_secret" });
    const data = await (client as unknown as { ui: { contributions: { list(params: object): Promise<{ items: { entry: Record<string, unknown> }[] }> } } }).ui.contributions.list({});
    expect(data.items.find((item) => item.entry["label"] === "Pin")?.entry["when"]).toEqual({ session_type: "chat" });
  });

  test("a reload of the plugin changes what the next call returns, and its revision", async () => {
    const before = await list();
    const same = await list();
    expect(same.revision).toBe(before.revision);
    await running.host.kernel.replace("acme", { options: { entries: { pin: pin("Pin v2"), extra: pin("Extra", { order: 20 }) } } } as never);
    const after = await list();
    expect(labels(after)).toEqual(["Extra", "Pin v2"]);
    expect(after.revision).not.toBe(before.revision);
  });

  test("the list carries manifestVersion, a rev per owner that moves with that owner's entries, and the refusals", async () => {
    const before = await list();
    expect(before.manifestVersion).toBe(1);
    expect(before.refusals).toEqual([]);
    const rev = (data: { owners: { owner: string; rev: number }[] }) => data.owners.find((one) => one.owner === "acme")?.rev;
    expect(Number.isInteger(rev(before))).toBe(true);
    await running.host.kernel.replace("acme", { options: { entries: { pin: pin("Pin v3"), extra: pin("Extra", { order: 20 }) } } } as never);
    expect(rev(await list())).not.toBe(rev(before));
  });

  test("unmounting the plugin empties its part of the list", async () => {
    await running.host.kernel.unmount("acme");
    expect((await list()).items).toEqual([]);
  });

  test("ui.slots.list serves the catalogue over REST and the SDK", async () => {
    const rest = (await call(running, "GET", `${HARNESS_PREFIX}/ui/slots`)).json.data;
    expect(rest.contract).toBe(8);
    expect(rest.slots.find((slot: { id: string }) => slot.id === "settings.tab")).toMatchObject({ since: 1, kinds: ["panel", "screen", "module"], cardinality: "many", scope: "settings", replaceable: true });
    const client = createClient({ baseUrl: running.url, token: "agha_ann_secret" });
    const viaSdk = await (client as unknown as { ui: { slots: { list(params: object): Promise<{ slots: { id: string }[] }> } } }).ui.slots.list({});
    expect(viaSdk.slots.length).toBe(rest.slots.length);
  });

  test("no token is refused at the door", async () => {
    const { status } = await call(running, "GET", `${HARNESS_PREFIX}/ui/contributions`, { token: null });
    expect(status).toBe(401);
  });
});

// `ui.plugins.*`, `include_preview`, `safe` and `ui.watch` over a real server with the `ui-plugins` plugin mounted on a temporary folder.
describe("ui plugins", () => {
  let plugins: Running;
  let live: string;
  let sources: string;
  let earlier: string | undefined;
  const manifest = (id: string, version: string, extra: Record<string, unknown>): string =>
    JSON.stringify({ id, name: "Demo", version, contract: 1, manifestVersion: 1, source: "local", entries: [{ id: `${id}.pin`, ...pin(`Demo ${version}`) }], ...extra });
  const source = (version: string, extra: Record<string, unknown> = {}, id = "demo"): string => {
    const folder = join(sources, id);
    mkdirSync(folder, { recursive: true });
    writeFileSync(join(folder, "ui.plugin.json"), manifest(id, version, extra));
    return folder;
  };
  const install = async (path: string, status: "preview" | "active") => (await call(plugins, "POST", `${HARNESS_PREFIX}/ui/plugins`, { body: { path, status } })).json.data;
  const served = async (query = ""): Promise<string[]> => labels((await call(plugins, "GET", `${HARNESS_PREFIX}/ui/contributions${query}`)).json.data);
  const listed = async () => (await call(plugins, "GET", `${HARNESS_PREFIX}/ui/plugins`)).json.data.items;
  /** The plugin reads its folder on a debounced watch: poll until `check` holds (a bounded wait). */
  const settled = async (check: () => Promise<boolean>): Promise<void> => {
    for (let attempt = 0; attempt < 50 && !(await check()); attempt += 1) {
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
  };
  const demo = async () => (await listed()).find((one: { id: string }) => one.id === "demo");

  beforeAll(async () => {
    earlier = process.env[UI_PLUGINS_DIR_ENV];
    const base = mkdtempSync(join(tmpdir(), "uip-"));
    live = join(base, "live");
    sources = join(base, "src");
    mkdirSync(live);
    process.env[UI_PLUGINS_DIR_ENV] = live;
    plugins = await startServer();
    await plugins.host.kernel.mount({ id: "ui-plugins", module: "@agent-harness/plugin-ui/Plugins", options: { directory: live, watch: true } } as never);
  });
  afterAll(() => {
    if (earlier === undefined) {
      delete process.env[UI_PLUGINS_DIR_ENV];
    } else {
      process.env[UI_PLUGINS_DIR_ENV] = earlier;
    }
    rmSync(join(live, ".."), { recursive: true, force: true });
  });

  test("a preview plugin is served only to a caller that asks for previews; safe mode hides it either way", async () => {
    expect((await install(source("1.0.0"), "preview")).application).toBe("applied");
    await settled(async () => (await served("?include_preview=true")).includes("Demo 1.0.0"));
    expect(await served()).not.toContain("Demo 1.0.0");
    expect(await served("?include_preview=true")).toContain("Demo 1.0.0");
    expect(await served("?include_preview=true&safe=true")).not.toContain("Demo 1.0.0");
  });

  test.each<[string, Record<string, unknown>]>([
    ["a contract above the host", { contract: 9 }],
    ["an engines range that excludes the host", { engines: { harness: ">=99.0.0" } }],
  ])("an incompatible install (%s) returns the refusal and writes nothing", async (_name, extra) => {
    const result = await install(source("1.0.0", extra, "later"), "active");
    expect(result).toMatchObject({ application: "failed", refusal: { code: "incompatible" } });
    expect(await listed()).not.toContainEqual(expect.objectContaining({ id: "later" }));
  });

  test("install lists the version, and a restore returns to version 1 as a new version", async () => {
    const first = await install(source("1.0.0"), "active");
    expect(first.document_version).toBeGreaterThanOrEqual(1);
    await install(source("2.0.0"), "active");
    expect(await demo()).toMatchObject({ version: "2.0.0", status: "active" });
    const restored = await call(plugins, "POST", `${HARNESS_PREFIX}/ui/plugins/demo/restore`, { body: { version: first.document_version } });
    expect(restored.json.data).toEqual({ application: "applied" });
    expect(await demo()).toMatchObject({ version: "1.0.0" });
  });

  test("a data source that calls a method off the allowlist is refused, naming it", async () => {
    const entry = { id: "demo.bad", slot: "chat.thread.before", order: 1, kind: "table", columns: ["a"], fields: ["a"], source: { method: "turns.start" } };
    const folder = source("1.0.0", { entries: [entry] }, "badsource");
    const result = (await call(plugins, "POST", `${HARNESS_PREFIX}/ui/plugins/validate`, { body: { path: folder } })).json.data;
    expect(result.ok).toBe(false);
    expect(result.problems.join("\n")).toContain("turns.start");
  });

  test("disable stops serving the plugin", async () => {
    await settled(async () => (await served()).includes("Demo 1.0.0"));
    await call(plugins, "POST", `${HARNESS_PREFIX}/ui/plugins/demo/status`, { body: { status: "disabled" } });
    await settled(async () => !(await served()).includes("Demo 1.0.0"));
    expect(await served()).not.toContain("Demo 1.0.0");
  });

  test("ui.watch delivers ui_changed after a plugin changes", async () => {
    const abort = new AbortController();
    const context = { host: plugins.host, caller: { caller: ANN, tenant: "default", scopes: ["*"] }, signal: abort.signal } as unknown as CallContext;
    const events = HOST_STREAMS["ui.watch"]!(context, {});
    const first = events.next();
    await install(source("3.0.0"), "active");
    const got = await Promise.race([first, new Promise<never>((_, reject) => setTimeout(() => reject(new Error("STALE: no ui_changed")), 8000))]);
    abort.abort();
    expect(got.value?.event).toMatchObject({ revision: expect.any(Number) });
  });
});
