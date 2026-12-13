import { describe, expect, test } from "bun:test";

import { AiCallerSchema } from "@agent-harness/core/Caller";
import { ScriptedGenerator, answer } from "../agent/EngineSupport";
import { buildSessionTrace } from "@agent-harness/plugin-trace/Builder";
import { createVisibility, OwnerOnly } from "@agent-harness/sessions/Access";
import type { IAccessPolicy } from "@agent-harness/sessions/Access";
import { summarizeFeedLine } from "@agent-harness/sessions/services/SessionFeed";
import { newSessionMemoryTombstone } from "@agent-harness/sessions/records/index";
import { liftMemoryTombstone, memoryEmbeddingStatus } from "@agent-harness/sessions/services/SessionMemoryAdmin";
import { tagSessionMemories } from "@agent-harness/sessions/services/SessionMemoryTags";
import { createSessionType } from "@agent-harness/sessions/services/SessionTypes";
import { updateSessionTypeSettings } from "@agent-harness/sessions/services/SessionTypeSettings";
import { asTenantAdmin } from "../db/support";
import { ann, bob, freshEnv } from "./ServicesCSupport";


/** The same environment under a policy where only `operator` configures types. */
class Operators extends OwnerOnly {
  override canConfigureTypes(caller: { id: string }): boolean {
    return caller.id === "operator";
  }
}

describe("a trace needs the right to view the session", () => {
  test("the owner reads it, another caller finds no session", async () => {
    const w = await freshEnv(new ScriptedGenerator(answer("hi")));
    const source = (caller: typeof ann) => ({ env: w.env, caller, provenanceOf: () => [] });
    expect((await buildSessionTrace(source(ann), w.session.id)).sessionId).toBe(w.session.id);
    await expect(buildSessionTrace(source(bob), w.session.id)).rejects.toMatchObject({ code: "session_not_found" });
  });
});

describe("a tenant's memory as a whole needs a tenant administrator", () => {
  test("embedding status and tagging are refused to a plain caller and allowed to an administrator", async () => {
    const w = await freshEnv(new ScriptedGenerator(answer("hi")));
    const admin = asTenantAdmin(w.env);
    await expect(memoryEmbeddingStatus(w.env, { tenant: "default", caller: ann })).rejects.toMatchObject({ code: "memory_admin_forbidden" });
    await expect(tagSessionMemories(w.env, { tenant: "default", caller: ann, tags: {} })).rejects.toMatchObject({ code: "memory_admin_forbidden" });
    expect((await memoryEmbeddingStatus(admin.env, { tenant: "default", caller: admin.caller })).pending).toBe(0);
    expect(await tagSessionMemories(admin.env, { tenant: "default", caller: admin.caller, tags: {} })).toEqual({ sessions: 0, memories: 0 });
  });

  test("a tombstone is lifted by its remover or an administrator, not by anyone else", async () => {
    const w = await freshEnv(new ScriptedGenerator(answer("hi")));
    const admin = asTenantAdmin(w.env);
    const add = async () => {
      const one = newSessionMemoryTombstone({ tenant: "default", agentRef: "agent", visibility: "tenant", statementHash: "h", createdBy: "ann" });
      await w.env.uow.memories.addTombstone(one);
      return one.id;
    };
    await expect(liftMemoryTombstone(w.env, { tenant: "default", caller: bob, tombstoneId: await add() })).rejects.toMatchObject({ code: "tombstone_lift_forbidden" });
    await expect(liftMemoryTombstone(w.env, { tenant: "default", caller: ann, tombstoneId: await add() })).resolves.toMatchObject({ lifted: true });
    await expect(liftMemoryTombstone(admin.env, { tenant: "default", caller: bob, tombstoneId: await add() })).resolves.toMatchObject({ lifted: true });
  });
});

describe("session type settings need the right to configure types", () => {
  test("the default policy lets the deployment's owner write; an operator policy refuses everyone else", async () => {
    const w = await freshEnv(new ScriptedGenerator(answer("hi")));
    await createSessionType(w.env, { caller: ann, code: "kind", name: "Kind" });
    expect((await updateSessionTypeSettings(w.env, { caller: ann, code: "kind", config: {} as never })).settings.version).toBe(1);
    const guarded = { ...w.env, access: new Operators() };
    await expect(updateSessionTypeSettings(guarded, { caller: ann, code: "kind" })).rejects.toMatchObject({ code: "type_settings_forbidden" });
    const operator = AiCallerSchema.parse({ id: "operator" });
    expect((await updateSessionTypeSettings(guarded, { caller: operator, code: "kind" })).changed).toBe(false);
  });

  test("without canConfigureTypes, only a caller who sees every tenant may", async () => {
    const w = await freshEnv(new ScriptedGenerator(answer("hi")));
    await createSessionType(w.env, { caller: ann, code: "kind", name: "Kind" });
    const bare = (tenant: string | null) => {
      const bound: IAccessPolicy = {
        canView: () => true,
        canRun: () => true,
        canAdmin: () => true,
        canSearchMemory: () => true,
        canSearchHistory: () => true,
        canReadFull: () => true,
        visibility: () => createVisibility({ everything: true, tenant }),
      };
      return { ...w.env, access: bound };
    };
    await expect(updateSessionTypeSettings(bare("acme"), { caller: ann, code: "kind" })).rejects.toMatchObject({ code: "type_settings_forbidden" });
    await expect(updateSessionTypeSettings(bare(null), { caller: ann, code: "kind" })).resolves.toMatchObject({ changed: true });
  });
});

describe("summarizeFeedLine", () => {
  const line = (e: Record<string, unknown>) => ({ v: 1, c: "commit", e: { seq: 4, ...e } });
  test.each([
    ["model.requested", { kind: "model.requested", step: 1, context: { messages: ["the whole prompt"] } }, { kind: "model.requested", step: 1 }],
    ["turn.prepared", { kind: "turn.prepared", model: "m", settings: { a: 1 } }, { kind: "turn.prepared", model: "m" }],
    ["context.built", { kind: "context.built", messages: 3, tools: ["t"] }, { kind: "context.built", messages: 3 }],
    ["tool.result", { kind: "tool.result", call: { name: "t" } }, { kind: "tool.result", call: { name: "t" } }],
  ])("%s under summary", (_name, given, kept) => {
    expect(summarizeFeedLine(line(given), "summary").e).toEqual({ seq: 4, ...kept });
  });

  test("full, and the default, return the line as it is", () => {
    const one = line({ kind: "model.requested", context: {} });
    expect(summarizeFeedLine(one, "full")).toBe(one);
    expect(summarizeFeedLine(one)).toBe(one);
  });
});
