import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { HARNESS_PREFIX } from "@agent-harness/protocol";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { UI_PLUGINS_DIR_ENV } from "@agent-harness/plugin-ui/Store";

import { call, cleanup, startServer } from "./Support";
import type { Running } from "./Support";

// The plugin manager's host side (docs/specs/PLUGINS_MANAGER_PLAN.md): the person's override of a shipped plugin row (`plugins.set_enabled`, `plugins.reset`) and the
// removal of an installed UI plugin (`ui.plugins.remove`), over a real server.

let base: string;
let overrides: string;
let running: Running;
const earlier = process.env[UI_PLUGINS_DIR_ENV];

beforeAll(async () => {
  base = mkdtempSync(join(tmpdir(), "plugman-"));
  overrides = join(base, "plugin-overrides.json");
  mkdirSync(join(base, "live"));
  process.env[UI_PLUGINS_DIR_ENV] = join(base, "live");
  running = await startServer({ pluginOverrides: overrides });
  await running.host.kernel.mount({ id: "ui-plugins", module: "@agent-harness/plugin-ui/Plugins", options: { directory: join(base, "live"), watch: false } } as never);
});
afterAll(async () => {
  await cleanup();
  if (earlier === undefined) {
    delete process.env[UI_PLUGINS_DIR_ENV];
  } else {
    process.env[UI_PLUGINS_DIR_ENV] = earlier;
  }
  rmSync(base, { recursive: true, force: true });
});

const row = async (id: string) => (await call(running, "GET", `${HARNESS_PREFIX}/plugins`)).json.data.items.find((one: { id: string }) => one.id === id);
const post = (path: string, body: Record<string, unknown>) => call(running, "POST", `${HARNESS_PREFIX}${path}`, { body });

describe("plugins.set_enabled and plugins.reset", () => {
  test("a shipped row is builtin; turning it off makes it system_modified and keeps the choice; reset puts it back", async () => {
    expect(await row("fake")).toMatchObject({ origin: "builtin", enabled: true, status: "mounted", can_disable: true });
    expect((await post("/plugins/fake/enabled", { enabled: false })).json.data).toMatchObject({ id: "fake", origin: "system_modified", enabled: false, status: "disabled" });
    expect(JSON.parse(readFileSync(overrides, "utf8"))).toMatchObject({ plugins: { fake: { enabled: false } } });
    expect((await post("/plugins/fake/reset", {})).json.data).toMatchObject({ origin: "builtin", enabled: true, status: "mounted" });
    expect(JSON.parse(readFileSync(overrides, "utf8")).plugins).toEqual({});
  });

  test("a row that provides a seam cannot be turned off", async () => {
    expect(await row("storage")).toMatchObject({ can_disable: false });
    const refused = await post("/plugins/storage/enabled", { enabled: false });
    expect(refused.status).toBe(422);
    expect(refused.json.error.code).toBe("invalid_input");
  });

  test("a host that starts with an override file applies it before the plugins mount", async () => {
    writeFileSync(overrides, JSON.stringify({ version: 1, plugins: { fake: { enabled: false } } }));
    const second = await startServer({ pluginOverrides: overrides });
    const items = (await call(second, "GET", `${HARNESS_PREFIX}/plugins`)).json.data.items;
    expect(items.find((one: { id: string }) => one.id === "fake")).toMatchObject({ origin: "system_modified", enabled: false, status: "disabled" });
  });
});

describe("ui.plugins.remove", () => {
  test("records a version, deletes the folder, and restore brings the plugin back", async () => {
    const files = {
      "ui.plugin.json": JSON.stringify({
        id: "pomodoro",
        name: "Pomodoro",
        version: "1.0.0",
        contract: 1,
        manifestVersion: 1,
        source: "local",
        entries: [{ id: "pomodoro.note", slot: "chat.thread.before", order: 1, kind: "markdown", text: "Focus" }],
      }),
    };
    expect((await post("/ui/plugins", { files, status: "active" })).json.data.application).toBe("applied");
    const removed = (await post("/ui/plugins/pomodoro/remove", {})).json.data;
    expect(removed.application).toBe("applied");
    expect(Number.isInteger(removed.document_version)).toBe(true);
    const listed = async () => (await call(running, "GET", `${HARNESS_PREFIX}/ui/plugins`)).json.data.items;
    expect(await listed()).toEqual([]);
    const back = await post("/ui/plugins/pomodoro/restore", { version: removed.document_version });
    expect(back.json.data).toEqual({ application: "applied" });
    expect(await listed()).toContainEqual(expect.objectContaining({ id: "pomodoro", origin: "user", status: "active" }));
  });
});
