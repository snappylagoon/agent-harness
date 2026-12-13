import { describe, expect, test } from "bun:test";

import { SessionConfigSchema } from "@agent-harness/sessions/records/Settings";
import type { SessionConfig } from "@agent-harness/sessions/records/Settings";
import { widenings } from "@agent-harness/sessions/SettingsGuard";
import { effectiveSessionConfig, withoutKeys } from "@agent-harness/sessions/SettingsLadder";
import { deleteSession } from "@agent-harness/sessions/services/Sessions";
import { getSessionSettings, updateSessionSettings } from "@agent-harness/sessions/services/SessionSettings";
import { ScriptedGenerator, answer } from "../agent/EngineSupport";
import { ann, bob, freshEnv } from "./ServicesCSupport";

// A session's own settings layer (docs/CONFIGURATION.md): the storage round trip on whichever database STORAGE_URL names, the ladder as pure
// functions, and what a session may not widen.

const cfg = (config: object): SessionConfig => SessionConfigSchema.parse(config);

describe("the session layer is stored in versions", () => {
  test("a write is a new version, the latest is read back, an unchanged write adds none, and a stranger sees no session", async () => {
    const w = await freshEnv(new ScriptedGenerator(answer("hi")));
    const read = async () => (await getSessionSettings(w.env, { caller: ann, sessionId: w.session.id })).settings;
    expect(await read()).toBeNull();
    const first = await updateSessionSettings(w.env, { caller: ann, sessionId: w.session.id, config: cfg({ agent: { budget: { maxSteps: 7 } } }) });
    const second = await updateSessionSettings(w.env, { caller: ann, sessionId: w.session.id, config: cfg({ limits: { maxTurns: 3 } }) });
    const same = await updateSessionSettings(w.env, { caller: ann, sessionId: w.session.id, config: cfg({ limits: { maxTurns: 3 } }) });
    expect([first.settings?.version, second.settings?.version, same.changed, same.settings?.version]).toEqual([1, 2, false, 2]);
    expect((await read())?.config).toEqual({ agent: { budget: { maxSteps: 7 } }, limits: { maxTurns: 3 } });
    expect((await w.uow.sessionSettings.versions(w.session.id)).map((row) => row.version)).toEqual([2, 1]);
    await expect(getSessionSettings(w.env, { caller: bob, sessionId: w.session.id })).rejects.toMatchObject({ code: "session_not_found" });
  });

  test("deleting the session deletes its layer", async () => {
    const w = await freshEnv(new ScriptedGenerator(answer("hi")));
    await updateSessionSettings(w.env, { caller: ann, sessionId: w.session.id, config: cfg({ agent: { budget: { maxSteps: 7 } } }) });
    await deleteSession(w.env, { caller: ann, sessionId: w.session.id });
    expect(await w.uow.sessionSettings.latest(w.session.id)).toBeNull();
  });
});

describe("the ladder", () => {
  const type = { sessionType: "chat", version: 1, runtime: null, createdAt: null, createdBy: null };
  const layer = (config: object) => ({ sessionId: "s", version: 1, createdAt: null, createdBy: null, config: cfg(config) });

  test.each([
    ["no session layer is the type's", { agent: { budget: { maxSteps: 5 } } }, undefined, { agent: { budget: { maxSteps: 5 } } }],
    ["the session's value beats the type's, the rest is the type's", { agent: { budget: { maxSteps: 5, maxSeconds: 60 } } }, { agent: { budget: { maxSteps: 30 } } }, { agent: { budget: { maxSteps: 30, maxSeconds: 60 } } }],
    ["a session's null removes a limit its type sets", { agent: { budget: { maxSteps: 5 } } }, { agent: { budget: { maxSteps: null } } }, { agent: { budget: { maxSteps: null } } }],
    ["files only narrow: a larger value reads as the type's", { files: { maxPerSession: 3 } }, { files: { maxPerSession: 50 } }, { files: { maxBytes: 33554432, maxPerSession: 3, ingest: true } }],
  ])("%s", (_name, typeConfig, own, expected) => {
    expect(effectiveSessionConfig({ ...type, config: cfg(typeConfig) }, own === undefined ? null : layer(own))).toEqual(cfg(expected));
  });

  test.each([
    ["a key", { agent: { budget: { maxSteps: 3, maxSeconds: 9 } } }, ["agent.budget.maxSteps"], { agent: { budget: { maxSeconds: 9 } } }],
    ["the last key of a group takes the group with it", { agent: { budget: { maxSteps: 3 } }, limits: { maxTurns: 2 } }, ["agent.budget.maxSteps"], { limits: { maxTurns: 2 } }],
    ["a whole group", { agent: { budget: { maxSteps: 3, maxSeconds: 9 } } }, ["agent.budget"], {}],
    ["a key that is not set", { limits: { maxTurns: 2 } }, ["agent.budget.maxSteps"], { limits: { maxTurns: 2 } }],
  ])("unset: %s", (_name, before, paths, after) => {
    expect(withoutKeys(cfg(before), paths)).toEqual(cfg(after));
  });
});

describe("what makes a session more permissive than its type", () => {
  const strict = cfg({ agent: { approvals: { autoApprove: "read" }, permissions: { mode: "manual", allow: ["read_*"] }, tools: { enabled: ["a", "b"] }, routing: { mode: "rules" } }, limits: { maxTurns: 10 }, operations: { memory: { options: { visibility: "owner" } } } });

  test.each([
    ["nothing set", {}, []],
    ["auto-approve higher", { agent: { approvals: { autoApprove: "write" } } }, ["agent.approvals.autoApprove"]],
    ["auto-approve equal", { agent: { approvals: { autoApprove: "read" } } }, []],
    ["a mode looser than manual", { agent: { permissions: { mode: "auto" } } }, ["agent.permissions"]],
    ["an allow the type does not have", { agent: { permissions: { allow: ["bash"] } } }, ["agent.permissions"]],
    ["a tool the type does not enable", { agent: { tools: { enabled: ["a", "c"] } } }, ["agent.tools.enabled"]],
    ["fewer tools", { agent: { tools: { enabled: ["a"] } } }, []],
    ["routing by an assistant over rules", { agent: { routing: { mode: "assistant" } } }, ["agent.routing.mode"]],
    ["more turns", { limits: { maxTurns: 11 } }, ["limits.maxTurns"]],
    ["fewer turns", { limits: { maxTurns: 2 } }, []],
    ["facts shared wider", { operations: { memory: { options: { visibility: "tenant" } } } }, ["operations.memory.options.visibility"]],
    ["facts shared as narrowly", { operations: { memory: { options: { visibility: "session" } } } }, []],
    ["recall from the tenant", { operations: { memory: { operations: { recall: { options: { sources: "tenant" } } } } } }, ["operations.memory.operations.recall.options.sources"]],
    ["labels created over the type's existing", { operations: { memory: { options: { labels: { mode: "create" } } } } }, []],
    ["the budget, the model and wait are free", { agent: { budget: { maxSteps: null }, generation: { text: { temperature: 0.1 } }, wait: { suspend: true } } }, []],
  ])("%s", (_name, over, wider) => {
    expect(widenings(strict, cfg(over))).toEqual(wider);
  });

  test.each([
    ["an aspect budget over the type's", { operations: { title: { budget: { max_tokens: 900 } } } }, ["operations.title.budget.max_tokens"]],
    ["an operation budget over the type's", { operations: { memory: { operations: { recall: { budget: { max_tokens: 900 } } } } } }, ["operations.memory.operations.recall.budget.max_tokens"]],
    ["a budget within the type's", { operations: { title: { budget: { max_tokens: 100 } } } }, []],
  ])("%s", (_name, over, wider) => {
    const held = cfg({ operations: { title: { budget: { max_tokens: 500 } }, memory: { operations: { recall: { budget: { max_tokens: 500 } } } } } });
    expect(widenings(held, cfg(over))).toEqual(wider);
  });

  test("a type that sets nothing is the strictest: any permission is wider, a limit is free to set", () => {
    expect(widenings(cfg({}), cfg({ agent: { approvals: { autoApprove: "read" } }, limits: { maxTurns: 99 } }))).toEqual(["agent.approvals.autoApprove"]);
  });
});
