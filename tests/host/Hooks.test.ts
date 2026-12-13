import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { HookDispatcher, HookEvent } from "@agent-harness/agent";
import type { HookInput, HookPayload } from "@agent-harness/agent";
import { AiCallerSchema } from "@agent-harness/core/Caller";
import { createHost } from "@agent-harness/host";
import type { HostOptions, IHost } from "@agent-harness/host";
import { MemoryFileStore } from "@agent-harness/sessions/FileStores";
import { BUILTIN_HOOKS, BUILTIN_HOOK_IDS } from "../../packages/host/src/BuiltinHooks";

/** The guards every host holds: the static ones, then the issue-first guard the host builds over its own lookup. */
const BUILTIN_IDS = [...BUILTIN_HOOKS.map((hook) => hook.id), BUILTIN_HOOK_IDS.IssueBeforeDelegation];

const caller = AiCallerSchema.parse({ id: "ann" });
const dirs: string[] = [];
const hosts: IHost[] = [];

async function open(options: HostOptions = {}): Promise<IHost> {
  const dir = mkdtempSync(join(tmpdir(), "host-hooks-"));
  dirs.push(dir);
  const host = await createHost({
    plugins: [
      { id: "clock", module: "@agent-harness/plugin-clock/Manual", options: { start: "2031-05-06T07:08:09Z" } },
      { id: "storage", module: "@agent-harness/plugin-storage/Storage", options: { url: `libsql:${dir.replaceAll("\\", "/")}/host.db` } },
      { id: "fake", module: "@agent-harness/plugin-providers/Fake", options: { replies: ["hello from the model"] } },
      { id: "own", module: "@agent-harness/plugin-harnesses/AgentHarness" },
      { id: "router", module: "@agent-harness/plugin-harnesses/Router" },
    ] as never,
    agent: { model: "fake:scripted" },
    ...options,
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
      // a file the OS still holds is a temp file: left for it
    }
  }
});

describe("createHost({ hooks })", () => {
  test("a dispatcher you built is the env's, a list of hooks is registered on a new one, and none leaves only the built-in guards", async () => {
    const shared = new HookDispatcher();
    expect((await (await open({ hooks: shared })).env()).hooks).toBe(shared);
    const hook: HookInput = { id: "watch", event: "PostCompact", handler: () => undefined };
    const made = (await (await open({ hooks: [hook] })).env()).hooks;
    expect(made?.hooks().map((spec) => spec.id)).toEqual([...BUILTIN_IDS, "watch"]);
    // none given: the host's own guards are all it holds
    expect((await (await open()).env()).hooks?.hooks().map((spec) => spec.id)).toEqual(BUILTIN_IDS);
  });

  test("every env of the host reads the same dispatcher, and a turn through the host fires its hooks with the real payloads", async () => {
    const seen: HookPayload[] = [];
    const watch = (event: string): HookInput => ({ id: `see_${event}`, event, handler: (payload) => void seen.push(payload) });
    const host = await open({ hooks: [watch(HookEvent.SessionStart), watch(HookEvent.MessageDisplay)] });
    expect((await host.env()).hooks).toBe((await host.env()).hooks);
    const { session } = await host.createSession({ caller, sessionType: "chat" });
    const out = await host.generate({ caller, sessionId: session.id, message: "hi" });
    await (await host.env()).hooks?.idle(out.turn.id, 2000);
    expect(seen.map((payload) => payload.event).sort()).toEqual(["message_display", "session_start"]);
    expect(seen.find((payload) => payload.event === "message_display")).toMatchObject({
      session_id: session.id,
      tenant: "default",
      turn_id: out.turn.id,
      text: "hello from the model",
    });
  });
});

describe("file_changed", () => {
  const watch = (seen: HookPayload[]): HookInput => ({ id: "files", event: HookEvent.FileChanged, handler: (payload) => void seen.push(payload) });
  const wait = async (host: IHost, count: number, seen: HookPayload[]) => {
    for (let i = 0; i < 40 && seen.length < count; i += 1) {
      await (await host.env()).hooks?.idle(null, 100);
    }
  };
  const open2 = (hooks?: HookInput[]) => open({ files: new MemoryFileStore(), extractors: true, loops: { files: false, recovery: false }, ...(hooks ? { hooks } : {}) });
  const bytes = (text: string) => new TextEncoder().encode(text);

  test("each change kind is one emission with metadata only, never the contents", async () => {
    const seen: HookPayload[] = [];
    const host = await open2([watch(seen)]);
    const { session } = await host.createSession({ caller });
    const attach = (name: string, mediaType: string, data: Uint8Array) => host.attach({ caller, sessionId: session.id, name, mediaType, data });
    const good = await attach("notes.txt", "text/plain", bytes("secret words"));
    const bad = await attach("broken.docx", "application/vnd.openxmlformats-officedocument.wordprocessingml.document", bytes("not a zip"));
    await host.drain();
    await host.deleteFile({ caller, fileId: good.id });
    await wait(host, 5, seen);
    const files = seen as unknown as { change: string; file_id: string; sha256_prefix: string }[];
    const changes = files.map((payload) => `${payload.change}:${payload.file_id === good.id ? "good" : "bad"}`).sort();
    expect(changes).toEqual(["attached:bad", "attached:good", "deleted:good", "ingest_failed:bad", "ingested:good"]);
    const ingested = files.find((payload) => payload.change === "ingested");
    expect(ingested).toMatchObject({ session_id: session.id, name: "notes.txt", media_type: "text/plain", bytes: 12, unit_count: 1, turn_id: null });
    expect(ingested?.sha256_prefix).toHaveLength(12);
    expect(JSON.stringify(seen)).not.toContain("secret words");
    expect(bad.id).not.toBe(good.id);
  });

  test("with no dispatcher attaching and deleting work as before", async () => {
    const host = await open2();
    const { session } = await host.createSession({ caller });
    const file = await host.attach({ caller, sessionId: session.id, name: "a.txt", mediaType: "text/plain", data: bytes("x") });
    await host.deleteFile({ caller, fileId: file.id });
    expect((await host.env()).hooks?.hooks().map((spec) => spec.id)).toEqual(BUILTIN_IDS);
    expect(await host.listFiles({ caller, sessionId: session.id })).toEqual([]);
  });
});

describe("config_change from the plugin registries", () => {
  test("the entries a plugin adds and removes in one tick are one emission, with keys and no value", async () => {
    const seen: HookPayload[] = [];
    const host = await open({ hooks: [{ id: "see", event: HookEvent.ConfigChange, handler: (payload) => void seen.push(payload) }] });
    await host.kernel.unmount("fake");
    await new Promise((resolve) => setTimeout(resolve, 50));
    const changes = seen.filter((payload) => payload.layer === "plugin_registry");
    expect(changes.length).toBeGreaterThan(0);
    for (const change of changes) {
      expect(change).toMatchObject({ session_id: null, turn_id: null });
      expect((change.keys as string[]).every((key) => key.startsWith(`${change.target_id}.`))).toBe(true);
    }
    expect(new Set(changes.map((change) => change.target_id)).size).toBe(changes.length);
    expect(JSON.stringify(seen)).not.toContain("hello from the model");
  });

  test("with no hooks the host forwards nothing", async () => {
    const host = await open();
    await host.kernel.unmount("fake");
    expect((await host.env()).hooks?.hooks().map((spec) => spec.id)).toEqual(BUILTIN_IDS);
  });
});
