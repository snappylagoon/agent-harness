import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { AiCallerSchema } from "@agent-harness/core/Caller";
import { createHost } from "@agent-harness/host";
import type { IHost } from "@agent-harness/host";
import { OwnerOnly } from "@agent-harness/sessions/Access";
import type { IAccessPolicy } from "@agent-harness/sessions/Access";
import { quietChat } from "./QuietChat";
import { FILES } from "../support/FileTools";

// The host methods of the settings history (docs/PROTOCOL.md, "Settings history"): versions, get with a version, diff and restore for a
// session and for a type. The guards of the update path run again on a restore: the sessions tests prove each one, this proves the host's.

const ann = AiCallerSchema.parse({ id: "ann" });
const root = AiCallerSchema.parse({ id: "root" });
const dirs: string[] = [];
const hosts: IHost[] = [];

/** `root` and the quiet-chat helper are operators; everyone else is owner-only. */
const policy: IAccessPolicy = (() => {
  const owner = new OwnerOnly();
  return {
    canView: (c, s) => owner.canView(c, s),
    canRun: (c, s) => owner.canRun(c, s),
    canAdmin: (c, s) => owner.canAdmin(c, s),
    canSearchMemory: () => true,
    canSearchHistory: () => true,
    canReadFull: () => true,
    canConfigureTypes: (c) => c.id === "root" || c.id === "quiet-chat",
    visibility: (c) => owner.visibility(c),
  };
})();

async function open(): Promise<IHost> {
  const dir = mkdtempSync(join(tmpdir(), "host-settingsversions-"));
  dirs.push(dir);
  const host = await createHost({
    plugins: [
      { id: "storage", module: "@agent-harness/plugin-storage/Storage", options: { url: `libsql:${dir.replaceAll("\\", "/")}/host.db` } },
      { id: "fake", module: "@agent-harness/plugin-providers/Fake", options: { replies: ["done"], cycle: true } },
      { id: "own", module: "@agent-harness/plugin-harnesses/AgentHarness" },
      { id: "router", module: "@agent-harness/plugin-harnesses/Router" },
      { id: "builtin", module: "@agent-harness/plugin-tools/Builtin", options: { root: dir, tools: [...FILES] } },
    ] as never,
    agent: { model: "fake:scripted" },
    access: policy,
    embedding: "none",
    loops: { embedding: false, files: false, recovery: false, turns: false } as never,
  });
  hosts.push(host);
  await quietChat(host);
  return host;
}

afterEach(async () => {
  await Promise.all(hosts.splice(0).map((host) => host.dispose()));
  for (const dir of dirs.splice(0)) {
    try {
      rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
    } catch {
      // a temp file the OS still holds
    }
  }
});

const refusedWith = async (work: Promise<unknown>): Promise<{ code?: string }> =>
  await work.then(
    () => ({}),
    (error: { code?: string }) => error,
  );

const typeSettings = (host: IHost, config: object) => host.updateSessionTypeSettings({ caller: root, code: "chat", config: config as never });
const sessionOf = async (host: IHost) => (await host.createSession({ caller: ann })).session.id;
const set = (host: IHost, sessionId: string, config: object) => host.updateSessionSettings({ caller: ann, sessionId, config: config as never });
const temperature = (value: number) => ({ agent: { generation: { text: { temperature: value } } } });

describe("a session's settings history over the host", () => {
  test("versions list newest first, and get takes a version", async () => {
    const host = await open();
    const sessionId = await sessionOf(host);
    await set(host, sessionId, temperature(0.1));
    await set(host, sessionId, temperature(0.2));
    const listed = await host.listSessionSettingsVersions({ caller: ann, sessionId });
    expect(listed.items.map((layer) => layer.version)).toEqual([2, 1]);
    const old = await host.getSessionSettings({ caller: ann, sessionId, version: 1 });
    expect(old.version).toBe(1);
    expect(old.config).toMatchObject(temperature(0.1));
    expect((await host.getSessionSettings({ caller: ann, sessionId })).version).toBe(2);
  });

  test("restore appends a version and answers the view; restoring the latest changes nothing", async () => {
    const host = await open();
    const sessionId = await sessionOf(host);
    await set(host, sessionId, temperature(0.1));
    await set(host, sessionId, temperature(0.2));
    const restored = await host.restoreSessionSettings({ caller: ann, sessionId, version: 1 });
    expect([restored.changed, restored.settings.version]).toEqual([true, 3]);
    expect(restored.settings.config).toMatchObject(temperature(0.1));
    expect((await host.restoreSessionSettings({ caller: ann, sessionId, version: 3 })).changed).toBe(false);
    const diff = await host.diffSessionSettings({ caller: ann, sessionId, from: 2, to: 3 });
    expect([diff.from, diff.to, diff.identical]).toEqual([2, 3, false]);
  });

  test("a non-operator cannot restore a version that is wider than the type now allows", async () => {
    const host = await open();
    await typeSettings(host, { agent: { approvals: { autoApprove: "write" } } });
    const sessionId = await sessionOf(host);
    await set(host, sessionId, { agent: { approvals: { autoApprove: "write" } } });
    await typeSettings(host, { agent: { approvals: { autoApprove: "read" } } });
    await set(host, sessionId, { agent: { approvals: { autoApprove: "read" } } });
    const refused = await refusedWith(host.restoreSessionSettings({ caller: ann, sessionId, version: 1 }));
    expect(refused.code).toBe("session_settings_forbidden");
    expect((await host.getSessionSettings({ caller: ann, sessionId })).version).toBe(2);
  });

  // [the call, the code]
  const refusals: [string, (host: IHost, sessionId: string) => Promise<unknown>, string][] = [
    ["restore of a missing version", (host, sessionId) => host.restoreSessionSettings({ caller: ann, sessionId, version: 9 }), "settings_version_not_found"],
    ["get of a missing version", (host, sessionId) => host.getSessionSettings({ caller: ann, sessionId, version: 9 }), "settings_version_not_found"],
    ["restore over a stale expected version", (host, sessionId) => host.restoreSessionSettings({ caller: ann, sessionId, version: 1, expectedVersion: 5 }), "settings_version_conflict"],
  ];
  test.each(refusals)("%s is refused", async (_name, call, code) => {
    const host = await open();
    const sessionId = await sessionOf(host);
    await set(host, sessionId, temperature(0.1));
    expect((await refusedWith(call(host, sessionId))).code).toBe(code);
  });
});

describe("a type's settings history over the host", () => {
  test("restore appends a version for an operator and is refused for anyone else", async () => {
    const host = await open();
    await typeSettings(host, temperature(0.1));
    await typeSettings(host, temperature(0.2));
    const before = (await host.getSessionTypeSettings({ caller: root, code: "chat" })).settings!.version;
    expect((await refusedWith(host.restoreSessionTypeSettings({ caller: ann, code: "chat", version: before - 1 }))).code).toBe("type_settings_forbidden");
    const restored = await host.restoreSessionTypeSettings({ caller: root, code: "chat", version: before - 1 });
    expect([restored.changed, restored.settings.version]).toEqual([true, before + 1]);
    expect(restored.settings.config).toMatchObject(temperature(0.1));
    const diff = await host.diffSessionTypeSettings({ caller: ann, code: "chat", from: before, to: before + 1 });
    expect(diff.identical).toBe(false);
  });
});
