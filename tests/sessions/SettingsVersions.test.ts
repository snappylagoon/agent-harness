import { describe, expect, test } from "bun:test";

import { HookDispatcher, HookEvent } from "@agent-harness/agent";
import type { HookPayload } from "@agent-harness/agent";
import { OwnerOnly } from "@agent-harness/sessions/Access";
import { newSessionSettings, newSessionTypeSettings, SessionConfigSchema } from "@agent-harness/sessions/records";
import type { SessionConfig, SessionRuntime } from "@agent-harness/sessions/records";
import { diffConfigs } from "@agent-harness/sessions/SettingsLadder";
import {
  diffSessionSettings,
  getSessionSettings,
  listSessionSettingsVersions,
  restoreSessionSettings,
  updateSessionSettings,
} from "@agent-harness/sessions/services/SessionSettings";
import {
  diffSessionTypeSettings,
  restoreSessionTypeSettings,
  updateSessionTypeSettings,
} from "@agent-harness/sessions/services/SessionTypeSettings";
import { createSessionEnv } from "@agent-harness/sessions/services/Support";
import { ScriptedGenerator, answer } from "../agent/EngineSupport";
import { fresh, seedSession } from "../db/support";
import { ann, sourceOf } from "./ServicesCSupport";

// Restore of a settings version (docs/CONFIGURATION.md, "Versions and restore") is a thin wrapper over the update path, so it cannot
// bypass a guard. Every guard of that path, where it lives, and the test that reaches it through restore:
//
//   guard                                   where (file:line)                                             test
//   right to configure types                services/SessionTypeSettings.ts:136 (canConfigureTypes)      "a type restore ... type_settings_forbidden"
//   invalid keys (schema)                   SessionTypeSettings.ts:150, SessionSettings.ts:123           "an old row the schema now rejects"
//   stale expectedVersion                   SessionTypeSettings.ts:157, SessionSettings.ts:129           "a stale expectedVersion"
//   graph settings (requireGraphSettings)   SessionTypeSettings.ts:170, SessionSettings.ts:137           "the session graph of the type"
//   harness (requireHarness)                SessionTypeSettings.ts:171                                    "a harness this deployment lacks"
//   session_graph_fixed                     SessionTypeSettings.ts:176                                    "a type that has sessions keeps its graph"
//   widening guard (SettingsGuard.ts:27)    SessionSettings.ts:138-141 (canConfigureTypes, widenings)    "a session restore ... widening"
//   no-op (nothing new is written)          SessionTypeSettings.ts:181, SessionSettings.ts:149           "restoring the content of the latest"
//   model-switch hooks                      SessionTypeSettings.ts:197, SessionSettings.ts:163           "a restore of another model"
//   ConfigChange                            SessionTypeSettings.ts:206, SessionSettings.ts:172 -> Hooks.ts:244   "config_change carries restored_from"
//   session access (Admin on the session)   SessionSettings.ts:124 (loadSession lock, SessionAction.Admin)      covered by the session restore rows

const cfg = (config: object): SessionConfig => SessionConfigSchema.parse(config);
const turns = (maxTurns: number): SessionConfig => cfg({ limits: { maxTurns } });
const model = (name: string): SessionConfig => cfg({ agent: { generation: { text: { model: name } } } });
const chat: SessionRuntime = { graph: "chat", harness: null };
const evaluation: SessionRuntime = { graph: "evaluation", harness: null };

/** Only `operator` configures types: `ann` owns the session and may change it, but is not an operator. */
class Operators extends OwnerOnly {
  override canConfigureTypes(caller: { id: string }): boolean {
    return caller.id === "operator";
  }
}

async function world(options: { readonly operators?: boolean } = {}) {
  const made = fresh();
  const seeded = await seedSession(made.uow, { ownerId: "ann", tenant: "acme" });
  await made.uow.commit();
  const dispatcher = new HookDispatcher();
  const seen: HookPayload[] = [];
  for (const event of [HookEvent.ConfigChange, HookEvent.PreModelSwitch]) {
    dispatcher.register({ id: `see_${event}`, event, handler: (payload) => void seen.push(payload) });
  }
  const base = createSessionEnv({
    uow: made.uow,
    clock: made.clock,
    agents: sourceOf(new ScriptedGenerator(answer("hi")), { clock: made.clock }),
    heartbeatSeconds: 0,
    hooks: dispatcher,
  });
  const env = options.operators === true ? { ...base, access: new Operators() } : base;
  const typeVersions = async () => (await made.uow.sessionTypes.settingsVersions("chat")).map((row) => row.version);
  const sessionVersions = async () => (await made.uow.sessionSettings.versions(seeded.session.id)).map((row) => row.version);
  /** The type's versions through the update path: each one replaces the layer. */
  const typeWrites = async (...layers: (readonly [SessionConfig] | readonly [SessionConfig, SessionRuntime | null])[]) => {
    for (const [config, runtime = null] of layers) {
      await updateSessionTypeSettings(base, { caller: ann, code: "chat", config, runtime: runtime ?? null, replace: true });
    }
  };
  const sessionWrites = async (...layers: readonly SessionConfig[]) => {
    for (const config of layers) {
      await updateSessionSettings(base, { caller: ann, sessionId: seeded.session.id, config, replace: true });
    }
  };
  /** A row written as the store holds it, bypassing the update path: an old row the guards would refuse today. */
  const typeRow = async (version: number, config: object, runtime: SessionRuntime | null = null) =>
    await made.uow.sessionTypes.addSettings(newSessionTypeSettings({ sessionType: "chat", version, config: config as never, runtime, createdAt: made.clock.now() }));
  const sessionRow = async (version: number, config: object) =>
    await made.uow.sessionSettings.add(newSessionSettings({ sessionId: seeded.session.id, version, config: config as never, createdAt: made.clock.now() }));
  // The store validates a row on write, so a key the schema later dropped is shown by the repository's read instead: an env whose
  // read of version `version` gives `config`.
  const staleEnv = (repository: "sessionTypes" | "sessionSettings", method: "settingsVersions" | "versions", version: number, config: object) => {
    const patched = (real: object) =>
      new Proxy(real, {
        get: (target, key) => {
          const value = Reflect.get(target, key) as unknown;
          if (key !== method) {
            return typeof value === "function" ? value.bind(target) : value;
          }
          return async (...args: unknown[]) =>
            ((await (value as (...a: unknown[]) => Promise<{ version: number }[]>).apply(target, args)) as { version: number }[]).map((row) => (row.version === version ? { ...row, config } : row));
        },
      });
    const uow = new Proxy(made.uow, { get: (target, key) => (key === repository ? patched(Reflect.get(target, key) as object) : Reflect.get(target, key)) });
    return { ...env, uow };
  };
  const events = async (): Promise<HookPayload[]> => {
    await dispatcher.idle(null, 2000);
    return seen.splice(0);
  };
  const restoreType = (version: number, extra: object = {}) => restoreSessionTypeSettings(env, { caller: ann, code: "chat", version, ...extra });
  const restoreSession = (version: number, extra: object = {}) =>
    restoreSessionSettings(env, { caller: ann, sessionId: seeded.session.id, version, ...extra });
  return { ...made, ...seeded, env, base, typeVersions, sessionVersions, typeWrites, sessionWrites, typeRow, sessionRow, staleEnv, events, restoreType, restoreSession };
}

describe("restoring a session type's settings", () => {
  test("restore v1 when v2 is the latest appends v3 with v1's config and runtime", async () => {
    const w = await world();
    await w.typeWrites([turns(3), chat], [turns(4), chat]);
    const restored = await w.restoreType(1);
    expect([restored.changed, restored.restoredFrom, restored.settings.version, restored.settings.config, restored.settings.runtime]).toEqual([true, 1, 3, turns(3), chat]);
    expect(await w.typeVersions()).toEqual([3, 2, 1]);
  });

  test("restoring the content of the latest writes nothing", async () => {
    const w = await world();
    await w.typeWrites([turns(3)], [turns(4)], [turns(3)]);
    const restored = await w.restoreType(1);
    expect([restored.changed, restored.settings.version]).toEqual([false, 3]);
    expect(await w.typeVersions()).toEqual([3, 2, 1]);
  });

  test("a version that does not exist", async () => {
    const w = await world();
    await w.typeWrites([turns(3)]);
    await expect(w.restoreType(9)).rejects.toMatchObject({ code: "settings_version_not_found" });
  });

  test("a stale expectedVersion is refused and writes nothing", async () => {
    const w = await world();
    await w.typeWrites([turns(3)], [turns(4)]);
    await expect(w.restoreType(1, { expectedVersion: 1 })).rejects.toMatchObject({ code: "settings_version_conflict" });
    expect(await w.typeVersions()).toEqual([2, 1]);
  });

  test("a type restore by a caller who may not configure types is type_settings_forbidden; an operator may", async () => {
    const w = await world({ operators: true });
    await w.typeWrites([turns(3)], [turns(4)]);
    await expect(w.restoreType(1)).rejects.toMatchObject({ code: "type_settings_forbidden" });
    expect((await restoreSessionTypeSettings(w.env, { caller: { ...ann, id: "operator" }, code: "chat", version: 1 })).changed).toBe(true);
  });

  test("a type that has sessions keeps its graph: restoring a version of another graph is session_graph_fixed", async () => {
    const w = await world();
    await w.typeRow(1, {}, evaluation);
    await w.typeRow(2, {}, chat);
    await expect(w.restoreType(1)).rejects.toMatchObject({ code: "session_graph_fixed" });
    expect(await w.typeVersions()).toEqual([2, 1]);
  });

  test.each([
    ["a setting its graph does not read", { operations: { title: { enabled: false } } }, evaluation, "graph_setting_not_allowed"],
    ["a setting with no session graph at all", { operations: { title: { enabled: false } } }, null, "session_graph_required"],
    ["a harness this deployment lacks", {}, { graph: "chat", harness: "ghost" }, "unknown_harness"],
  ])("the session graph of the type: %s", async (_name, config, runtime, code) => {
    const w = await world();
    await w.typeRow(1, config, runtime);
    await w.typeRow(2, {}, chat);
    await expect(w.restoreType(1)).rejects.toMatchObject({ code });
    expect(await w.typeVersions()).toEqual([2, 1]);
  });

  test("an old row the schema now rejects is refused and nothing is written", async () => {
    const w = await world();
    await w.typeWrites([turns(3)], [turns(4)]);
    const stale = w.staleEnv("sessionTypes", "settingsVersions", 1, { noLongerASetting: 1 });
    await expect(restoreSessionTypeSettings(stale, { caller: ann, code: "chat", version: 1 })).rejects.toMatchObject({ name: "ZodError" });
    expect(await w.typeVersions()).toEqual([2, 1]);
  });

  test("a restore of another model fires the model-switch hooks", async () => {
    const w = await world();
    await w.typeWrites([model("test:a")], [model("test:b")]);
    await w.events();
    await w.restoreType(1);
    expect((await w.events()).filter((p) => p.event === HookEvent.PreModelSwitch).map((p) => [p.from_model, p.to_model])).toEqual([["test:b", "test:a"]]);
  });

  test("config_change carries restored_from on a restore and null on a plain update", async () => {
    const w = await world();
    await w.typeWrites([turns(3)], [turns(4)]);
    await w.events();
    await w.restoreType(1);
    await w.typeWrites([turns(9)]);
    const changes = (await w.events()).filter((p) => p.event === HookEvent.ConfigChange);
    expect(changes.map((p) => [p.keys, p.restored_from])).toEqual([[["limits.maxTurns"], 1], [["limits.maxTurns"], null]]);
  });
});

describe("restoring a session's own settings", () => {
  test("restore v1 when v2 is the latest appends v3 with v1's config", async () => {
    const w = await world();
    await w.sessionWrites(turns(3), turns(4));
    const restored = await w.restoreSession(1);
    expect([restored.changed, restored.restoredFrom, restored.settings?.version, restored.settings?.config]).toEqual([true, 1, 3, turns(3)]);
    expect(await w.sessionVersions()).toEqual([3, 2, 1]);
  });

  test("restoring the content of the latest writes nothing", async () => {
    const w = await world();
    await w.sessionWrites(turns(3), turns(4), turns(3));
    const restored = await w.restoreSession(1);
    expect([restored.changed, restored.settings?.version]).toEqual([false, 3]);
    expect(await w.sessionVersions()).toEqual([3, 2, 1]);
  });

  test("a version that does not exist", async () => {
    const w = await world();
    await w.sessionWrites(turns(3));
    await expect(w.restoreSession(9)).rejects.toMatchObject({ code: "settings_version_not_found" });
  });

  test("a stale expectedVersion is refused and writes nothing", async () => {
    const w = await world();
    await w.sessionWrites(turns(3), turns(4));
    await expect(w.restoreSession(1, { expectedVersion: 1 })).rejects.toMatchObject({ code: "settings_version_conflict" });
    expect(await w.sessionVersions()).toEqual([2, 1]);
  });

  test.each([
    ["not an operator", true, "session_settings_forbidden"],
    ["an operator", false, null],
  ])("a session restore that would widen over the type's settings: %s", async (_name, guarded, code) => {
    const w = await world({ operators: guarded });
    await w.sessionRow(1, { agent: { approvals: { autoApprove: "write" } } });
    await w.sessionRow(2, { limits: { maxTurns: 3 } });
    if (code === null) {
      expect((await w.restoreSession(1)).changed).toBe(true);
    } else {
      await expect(w.restoreSession(1)).rejects.toMatchObject({ code });
      expect(await w.sessionVersions()).toEqual([2, 1]);
    }
  });

  test.each([
    ["no session graph in the type", null, "session_graph_required"],
    ["a graph that does not read it", evaluation, "graph_setting_not_allowed"],
  ])("the session graph of the type: %s", async (_name, runtime, code) => {
    const w = await world();
    await w.typeRow(1, {}, runtime);
    await w.sessionRow(1, { operations: { title: { enabled: false } } });
    await w.sessionRow(2, { limits: { maxTurns: 3 } });
    await expect(w.restoreSession(1)).rejects.toMatchObject({ code });
    expect(await w.sessionVersions()).toEqual([2, 1]);
  });

  test("an old row the schema now rejects is refused and nothing is written", async () => {
    const w = await world();
    await w.sessionWrites(turns(3), turns(4));
    const stale = w.staleEnv("sessionSettings", "versions", 1, { noLongerASetting: 1 });
    await expect(restoreSessionSettings(stale, { caller: ann, sessionId: w.session.id, version: 1 })).rejects.toMatchObject({ name: "ZodError" });
    expect(await w.sessionVersions()).toEqual([2, 1]);
  });

  test("a stranger finds no session", async () => {
    const w = await world();
    await w.sessionWrites(turns(3));
    await expect(restoreSessionSettings(w.env, { caller: { ...ann, id: "bob" }, sessionId: w.session.id, version: 1 })).rejects.toMatchObject({ code: "session_not_found" });
  });

  test("a restore of another model fires the model-switch hooks", async () => {
    const w = await world();
    await w.sessionWrites(model("test:a"), model("test:b"));
    await w.events();
    await w.restoreSession(1);
    expect((await w.events()).filter((p) => p.event === HookEvent.PreModelSwitch).map((p) => [p.from_model, p.to_model])).toEqual([["test:b", "test:a"]]);
  });

  test("config_change carries restored_from on a restore and null on a plain update", async () => {
    const w = await world();
    await w.sessionWrites(turns(3), turns(4));
    await w.events();
    await w.restoreSession(1);
    await w.sessionWrites(turns(9));
    const changes = (await w.events()).filter((p) => p.event === HookEvent.ConfigChange);
    expect(changes.map((p) => [p.layer, p.restored_from])).toEqual([["session", 1], ["session", null]]);
  });
});

describe("reading versions", () => {
  test("a session's versions: list newest first, get one by number, 0 is the empty layer, a missing one is not found", async () => {
    const w = await world();
    await w.sessionWrites(turns(3), turns(4));
    expect((await listSessionSettingsVersions(w.env, { caller: ann, sessionId: w.session.id })).items.map((row) => row.version)).toEqual([2, 1]);
    expect((await getSessionSettings(w.env, { caller: ann, sessionId: w.session.id, version: 1 })).settings?.config).toEqual(turns(3));
    await expect(getSessionSettings(w.env, { caller: ann, sessionId: w.session.id, version: 5 })).rejects.toMatchObject({ code: "settings_version_not_found" });
  });

  test("the diff of a session's versions defaults to the one before the latest and the latest; 0 is empty", async () => {
    const w = await world();
    await w.sessionWrites(turns(3), turns(4));
    const input = { caller: ann, sessionId: w.session.id };
    expect(await diffSessionSettings(w.env, input)).toMatchObject({ from: 1, to: 2, identical: false, changes: [{ path: "/limits.maxTurns", op: "replace", before: 3, after: 4 }] });
    expect(await diffSessionSettings(w.env, { ...input, from: 0, to: 1 })).toMatchObject({ changes: [{ path: "/limits.maxTurns", op: "add", after: 3 }] });
  });

  test("the diff of a type's versions includes its runtime", async () => {
    const w = await world();
    await w.typeWrites([turns(3), chat], [turns(3), chat]);
    expect(await diffSessionTypeSettings(w.env, { caller: ann, code: "chat" })).toMatchObject({ from: 0, to: 1 });
    await w.typeRow(2, { limits: { maxTurns: 3 } }, evaluation);
    expect((await diffSessionTypeSettings(w.env, { caller: ann, code: "chat" })).changes).toEqual([{ path: "/runtime.graph", op: "replace", before: "chat", after: "evaluation" }]);
  });
});

describe("diffConfigs", () => {
  const change = (path: string, op: string, before?: unknown, after?: unknown) => ({ path, op, ...(before === undefined ? {} : { before }), ...(after === undefined ? {} : { after }) });
  test.each([
    ["a key added", {}, { limits: { maxTurns: 3 } }, undefined, [change("/limits.maxTurns", "add", undefined, 3)]],
    ["a key removed", { limits: { maxTurns: 3 } }, {}, undefined, [change("/limits.maxTurns", "remove", 3)]],
    ["a value replaced", { limits: { maxTurns: 3 } }, { limits: { maxTurns: 5 } }, undefined, [change("/limits.maxTurns", "replace", 3, 5)]],
    ["a nested key", { agent: { budget: { maxSteps: 3, maxSeconds: 9 } } }, { agent: { budget: { maxSteps: 4, maxSeconds: 9 } } }, undefined, [change("/agent.budget.maxSteps", "replace", 3, 4)]],
    ["the runtime", {}, {}, { from: chat, to: evaluation }, [change("/runtime.graph", "replace", "chat", "evaluation")]],
    ["identical", { limits: { maxTurns: 3 } }, { limits: { maxTurns: 3 } }, { from: chat, to: chat }, []],
  ])("%s", (_name, a, b, runtimes, changes) => {
    const diff = diffConfigs(cfg(a), cfg(b), runtimes);
    expect(diff.changes).toEqual(changes as never);
    expect(diff.identical).toBe(changes.length === 0);
  });

  test("from the default: a null layer sets nothing", () => {
    expect(diffConfigs(null, cfg({ limits: { maxTurns: 3 } })).changes).toEqual([change("/limits.maxTurns", "add", undefined, 3)] as never);
  });
});
