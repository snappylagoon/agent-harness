import { describe, expect, test } from "bun:test";

import { AiHarnessRegistry } from "@agent-harness/agent";
import { INTERNAL_HARNESS_CAPABILITIES } from "@agent-harness/agent/harness/Internal";
import { SessionAgentSource } from "@agent-harness/sessions/Runtime";
import { newSessionSettings, newSessionTypeSettings, SessionConfigSchema } from "@agent-harness/sessions/records";
import type { SessionConfig, SessionRuntime } from "@agent-harness/sessions/records";
import { diffConfigs, effectiveRuntime, effectiveSessionConfig, withoutKeys } from "@agent-harness/sessions/SettingsLadder";
import { updateSessionSettings } from "@agent-harness/sessions/services/SessionSettings";
import { updateSessionTypeSettings } from "@agent-harness/sessions/services/SessionTypeSettings";
import { createSessionEnv } from "@agent-harness/sessions/services/Support";
import { ScriptedGenerator, answer } from "../agent/EngineSupport";
import { fresh, seedSession } from "../db/support";
import { ann, sourceOf } from "./ServicesCSupport";

// A session may choose its harness in its own layer (docs/CONFIGURATION.md, "A session inherits its type's settings").
// Precedence: session > type runtime > agent definition > internal. The session graph stays the type's alone.

const cfg = (config: object): SessionConfig => SessionConfigSchema.parse(config);
const typeRuntime = (harness: string | null): SessionRuntime => ({ graph: "chat", harness });
const layerOf = (harness?: string) => ({ config: cfg(harness === undefined ? {} : { harness }) });
const typeOf = (runtime: SessionRuntime | null) => newSessionTypeSettings({ sessionType: "chat", version: 1, config: cfg({}), runtime, createdAt: new Date(0).toISOString() as never });

/** A registry with `claude_code` and `codex` beside `internal`: each builds nothing but records that it was asked. */
function registry(built: string[]): AiHarnessRegistry {
  const entry = (name: string) => ({ name, description: name, capabilities: INTERNAL_HARNESS_CAPABILITIES, build: () => (built.push(name), null) });
  return AiHarnessRegistry.default().register(entry("claude_code")).register(entry("codex"));
}

async function world() {
  const made = fresh();
  const seeded = await seedSession(made.uow, { ownerId: "ann", tenant: "acme" });
  await made.uow.commit();
  const env = { ...createSessionEnv({ uow: made.uow, clock: made.clock, agents: sourceOf(new ScriptedGenerator(answer("hi")), { clock: made.clock }), heartbeatSeconds: 0 }), harnesses: registry([]) };
  const write = async (config: object, extra: object = {}) =>
    await updateSessionSettings(env, { caller: ann, sessionId: seeded.session.id, config: cfg(config), ...extra });
  return { ...made, ...seeded, env, write };
}

describe("the harness a session runs on", () => {
  test("effectiveRuntime: the session's harness wins over the type's, the graph stays the type's", () => {
    const table: readonly (readonly [string, SessionRuntime | null, string | undefined, SessionRuntime | null])[] = [
      ["the type's own when the session sets none", typeRuntime("codex"), undefined, typeRuntime("codex")],
      ["the session's over the type's", typeRuntime("codex"), "claude_code", typeRuntime("claude_code")],
      ["the session's over a type with no harness", typeRuntime(null), "claude_code", typeRuntime("claude_code")],
      ["no runtime stays none (the turn reads config.harness)", null, "claude_code", null],
    ];
    for (const [name, runtime, session, expected] of table) {
      expect([name, effectiveRuntime(typeOf(runtime), layerOf(session))]).toEqual([name, expected]);
    }
  });

  test("the harness is merged over the type's layer like every key, and left alone by a layer that omits it", () => {
    expect(effectiveSessionConfig(null, { config: cfg({ harness: "codex" }) } as never, null).harness).toBe("codex");
    expect(effectiveSessionConfig(null, { config: cfg({ limits: { maxTurns: 2 } }) } as never, null).harness).toBeUndefined();
  });

  test("the agent source takes session, then type runtime, then the definition, then internal", async () => {
    const table: readonly (readonly [string, string | undefined, string | null, string | null, string])[] = [
      ["session first", "claude_code", "codex", "codex", "claude_code"],
      ["type runtime over the definition", undefined, "codex", "claude_code", "codex"],
      ["the definition when the type names none", undefined, null, "claude_code", "claude_code"],
      ["internal when nothing names one", undefined, null, null, "internal"],
    ];
    for (const [name, session, type, definition, expected] of table) {
      const built: string[] = [];
      const source = new SessionAgentSource(
        (async () => ({ identity: "a", client: {}, agent: {}, harness: definition, harnessOptions: {}, revision: null, definition: {} })) as never,
        registry(built),
        { make: (() => ({})) as never },
      );
      const runtime = effectiveRuntime(typeOf(typeRuntime(type)), layerOf(session));
      await source.agentFor({} as never, cfg(session === undefined ? {} : { harness: session }), { runtime, commit: (async () => undefined) as never });
      expect([name, built[0] ?? "internal"]).toEqual([name, expected]);
    }
  });

  test("a harness the registry lacks fails the turn with no fallback", async () => {
    const source = new SessionAgentSource((async () => ({ identity: "a", client: {}, agent: {}, harness: null, harnessOptions: {}, revision: null, definition: {} })) as never, registry([]), { make: (() => ({})) as never });
    await expect(source.agentFor({} as never, cfg({ harness: "ghost" }), { runtime: null, commit: (async () => undefined) as never })).rejects.toThrow("no harness 'ghost'");
  });

  test("writing a layer: a known harness is kept, an unknown one is refused unknown_harness", async () => {
    const w = await world();
    expect((await w.write({ harness: "claude_code" })).settings?.config.harness).toBe("claude_code");
    await expect(w.write({ harness: "ghost" })).rejects.toMatchObject({ code: "unknown_harness" });
    expect((await w.uow.sessionSettings.latest(w.session.id))?.config.harness).toBe("claude_code");
  });

  test("an unprivileged owner may set it (it is not a widening of tool access)", async () => {
    const w = await world();
    await expect(w.write({ harness: "codex" })).resolves.toMatchObject({ changed: true });
  });

  test("unset and replace give the key back to the type", async () => {
    const w = await world();
    await w.write({ harness: "codex", limits: { maxTurns: 3 } });
    expect((await w.write({}, { unset: ["harness"] })).settings?.config).toEqual(cfg({ limits: { maxTurns: 3 } }));
    await w.write({ harness: "codex" });
    expect((await w.write({ limits: { maxTurns: 3 } }, { replace: true })).settings?.config.harness).toBeUndefined();
    expect(withoutKeys(cfg({ harness: "codex" }), ["harness"])).toEqual(cfg({}));
  });

  test("the diff names the key", () => {
    const diff = diffConfigs(cfg({}), cfg({ harness: "codex" }));
    expect(diff.changes).toEqual([{ path: "/harness", op: "add", after: "codex" }] as never);
  });

  test("a type's own layer does not carry it: the type names its harness in its runtime", async () => {
    const w = await world();
    await expect(updateSessionTypeSettings(w.env, { caller: ann, code: "chat", config: cfg({ harness: "codex" }), runtime: typeRuntime(null) })).rejects.toMatchObject({ code: "type_harness_in_runtime" });
  });

  test("a stored row keeps the key through the store", async () => {
    const w = await world();
    await w.uow.sessionSettings.add(newSessionSettings({ sessionId: w.session.id, version: 1, config: cfg({ harness: "codex" }), createdAt: w.clock.now() }));
    expect((await w.uow.sessionSettings.latest(w.session.id))?.config.harness).toBe("codex");
  });
});
