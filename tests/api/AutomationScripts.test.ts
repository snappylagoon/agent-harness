import { afterEach, describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { createClient, createLocalClient } from "@agent-harness/client-sdk/index";
import { AiErrorCode } from "@agent-harness/core";
import { EventType } from "@agent-harness/event-bus";
import { AUTOMATION_DOCUMENT_KIND, AUTOMATION_SOURCE_MAX_BYTES, HARNESS_PREFIX, Scope } from "@agent-harness/protocol";
import { createAutomationScript, updateAutomationScript, deleteAutomationScript } from "@agent-harness/sessions/services/AutomationScripts";
import { getVersion, pruneVersions } from "@agent-harness/sessions/services/DocumentVersions";
import { OwnerOnly } from "@agent-harness/sessions/Access";
import { ANN, BOB, call, cleanup, startServer } from "./Support";

afterEach(cleanup);
const root = `${HARNESS_PREFIX}/automation/scripts`;
const manifest = { apiVersion: 1, language: "typescript" } as const;
const body = { name: "Fixture", source: "throw new Error('source must never execute');\r\n// sk-live-abcdefghijklmnopqrstuvwx1234\u0000😀", manifest };
const code = (promise: Promise<unknown>) => promise.then(() => "none", (error: { code: string }) => error.code);

describe("session automation catalogue", () => {
  test("REST SDK preserves executable bytes, hashes them, and reads immutable history", async () => {
    const running = await startServer();
    const { session } = await running.host.createSession({ caller: ANN });
    const sdk = createClient({ baseUrl: running.url, token: "agha_ann_secret" });
    const script = await sdk.automation.scripts.create({ sessionId: session.id, ...body });
    expect(script.source).toBe(body.source);
    expect(script.sourceSha256).toBe(createHash("sha256").update(body.source).digest("hex"));
    const edited = await sdk.automation.scripts.update({ scriptId: script.id, expectedRevision: 1, ...body, name: "Changed", source: "invalid JavaScript is permitted on save" });
    expect(edited.revision).toBe(2);
    expect(await sdk.automation.scripts.get({ scriptId: script.id, revision: 1 })).toMatchObject({ name: body.name, source: body.source, sourceSha256: script.sourceSha256 });
    const listed = await sdk.automation.scripts.list({ sessionId: session.id });
    expect(listed.items).toHaveLength(1);
    expect(listed.items[0]).not.toHaveProperty("source");
    await sdk.close();
  });

  test.each(["edit", "delete"] as const)("stale %s loses the optimistic revision race", async (operation) => {
    const { host } = await startServer();
    const { session } = await host.createSession({ caller: ANN });
    const script = await host.createAutomationScript({ caller: ANN, sessionId: session.id, ...body });
    await host.updateAutomationScript({ caller: ANN, scriptId: script.id, expectedRevision: 1, ...body, source: "second" });
    const stale = operation === "edit" ? host.updateAutomationScript({ caller: ANN, scriptId: script.id, expectedRevision: 1, ...body }) : host.deleteAutomationScript({ caller: ANN, scriptId: script.id, expectedRevision: 1 });
    expect(await code(stale)).toBe(AiErrorCode.VersionConflict);
    expect((await host.getAutomationScript({ caller: ANN, scriptId: script.id })).revision).toBe(2);
  });

  test("concurrent edit and delete admit one winner", async () => {
    const { host } = await startServer();
    const { session } = await host.createSession({ caller: ANN });
    const script = await host.createAutomationScript({ caller: ANN, sessionId: session.id, ...body });
    const outcomes = await host.withEnv(async (env) => Promise.allSettled([
      updateAutomationScript(env, { caller: ANN, scriptId: script.id, expectedRevision: 1, ...body, source: "winner" }),
      deleteAutomationScript(env, { caller: ANN, scriptId: script.id, expectedRevision: 1 }),
    ]));
    expect(outcomes.filter((result) => result.status === "fulfilled")).toHaveLength(1);
    expect(outcomes.filter((result) => result.status === "rejected").map((result) => result.reason.code)).toEqual([AiErrorCode.VersionConflict]);
  });

  test("delete is idempotent and explicit historical reads survive tombstoning and generic pruning", async () => {
    const { host } = await startServer();
    const { session } = await host.createSession({ caller: ANN });
    const script = await host.createAutomationScript({ caller: ANN, sessionId: session.id, ...body });
    const input = { caller: ANN, scriptId: script.id, expectedRevision: 1 };
    await host.deleteAutomationScript(input);
    expect(await host.deleteAutomationScript(input)).toEqual({ deleted: true });
    expect(await code(host.getAutomationScript(input))).toBe(AiErrorCode.AutomationScriptNotFound);
    await host.withEnv((env) => pruneVersions({ uow: env.uow, clock: { now: () => new Date("2099-01-01") }, retention: { keep: 1, maxAgeDays: 0 } }));
    expect((await host.getAutomationScript({ ...input, revision: 1 })).source).toBe(body.source);
    expect((await host.listAutomationScripts({ caller: ANN, sessionId: session.id })).items).toEqual([]);
  });

  test.each(["foreign owner", "foreign tenant", "scope"] as const)("%s cannot read or mutate source", async (caseName) => {
    const running = await startServer(caseName === "foreign tenant" ? { tenant: "primary" } : {});
    const { host } = running;
    const { session } = await host.createSession({ caller: ANN, ...(caseName === "foreign tenant" ? { tenant: "other" } : {}) });
    const script = await host.withEnv((env) => createAutomationScript(env, { caller: ANN, sessionId: session.id, ...body }), caseName === "foreign tenant" ? { access: new OwnerOnly("other") } : {});
    if (caseName === "scope") {
      expect((await call(running, "GET", `${root}/${script.id}`, { token: "agha_reader_secret" })).status).toBe(403);
      expect((await call(running, "DELETE", `${root}/${script.id}`, { token: "agha_reader_secret", body: { expected_revision: 1 } })).status).toBe(403);
    } else {
      const caller = caseName === "foreign owner" ? BOB : ANN;
      for (const action of [() => host.getAutomationScript({ caller, scriptId: script.id }), () => host.updateAutomationScript({ caller, scriptId: script.id, expectedRevision: 1, ...body }), () => host.deleteAutomationScript({ caller, scriptId: script.id, expectedRevision: 1 })]) {
        expect(await code(action())).toBe(AiErrorCode.AutomationScriptNotFound);
      }
    }
  });

  test("rollback hides source, row and transactional fact", async () => {
    const { host } = await startServer();
    const { session } = await host.createSession({ caller: ANN });
    const bus = await host.bus();
    const head = await bus.head();
    let scriptId = "";
    await expect(host.withEnv(async (env) => {
      scriptId = (await createAutomationScript(env, { caller: ANN, sessionId: session.id, ...body })).id;
      throw new Error("rollback fixture");
    })).rejects.toThrow("rollback fixture");
    expect(await code(host.getAutomationScript({ caller: ANN, scriptId }))).toBe(AiErrorCode.AutomationScriptNotFound);
    expect((await bus.read(["**"], head, 200)).events.filter((event) => event.type === EventType.AutomationScriptChanged)).toEqual([]);
    await host.withEnv(async (env) => expect(await env.uow.documentVersions.latest(AUTOMATION_DOCUMENT_KIND, scriptId)).toBeNull());
  });

  test("committed facts carry a nonempty session id and no source, names or hashes", async () => {
    const { host } = await startServer();
    const { session } = await host.createSession({ caller: ANN });
    const bus = await host.bus();
    const head = await bus.head();
    const script = await host.createAutomationScript({ caller: ANN, sessionId: session.id, ...body });
    const events = (await bus.read(["**"], head, 200)).events.filter((event) => event.type === EventType.AutomationScriptChanged);
    expect(events.map((event) => event.data)).toEqual([{ session_id: session.id, tenant: session.tenant, owner_id: session.ownerId, script_id: script.id, revision: 1, state: "active" }]);
  });

  test.each([AUTOMATION_SOURCE_MAX_BYTES, AUTOMATION_SOURCE_MAX_BYTES + 1])("UTF-8 source limit at %s bytes", async (bytes) => {
    const { host } = await startServer();
    const { session } = await host.createSession({ caller: ANN });
    const source = "é".repeat(Math.floor(bytes / 2)) + (bytes % 2 ? "a" : "");
    const saving = host.createAutomationScript({ caller: ANN, sessionId: session.id, ...body, source });
    if (bytes > AUTOMATION_SOURCE_MAX_BYTES) expect(await code(saving)).toBe(AiErrorCode.InvalidInput);
    else expect((await saving).source).toBe(source);
  });

  test("host-wide version reads cannot bypass session authorization", async () => {
    const { host } = await startServer();
    const { session } = await host.createSession({ caller: ANN });
    const script = await host.createAutomationScript({ caller: ANN, sessionId: session.id, ...body });
    expect(await code(host.withEnv((env) => getVersion({ uow: env.uow, clock: env.clock }, { kind: AUTOMATION_DOCUMENT_KIND, key: script.id, version: 1 })))).toBe(AiErrorCode.VersionKindUnsupported);
  });

  test("local SDK mutations and REST reads share the same source contract", async () => {
    const running = await startServer();
    const { session } = await running.host.createSession({ caller: ANN });
    const local = createLocalClient(async ({ method, params }) => {
      const answer = await running.server.dispatch({ method, params, caller: { caller: ANN, tenant: "default", scopes: ["*"] } });
      return answer.ok ? answer.data : { ok: false, error: answer.error };
    });
    const made = await local.automation.scripts.create({ sessionId: session.id, ...body });
    const got = await call(running, "GET", `${root}/${made.id}`);
    expect(got.json.data).toMatchObject({ source: body.source, source_sha256: made.sourceSha256, manifest: { api_version: 1, language: "typescript" } });
    await local.close();
  });

  test("session Run permission does not authorize catalogue deletion", async () => {
    const access = new OwnerOnly();
    access.canAdmin = () => false;
    const running = await startServer({ access });
    const { session } = await running.host.createSession({ caller: ANN });
    const script = await running.host.createAutomationScript({ caller: ANN, sessionId: session.id, ...body });
    const deletion = await call(running, "DELETE", `${root}/${script.id}`, { body: { expected_revision: 1 } });
    expect(deletion.status).toBe(403);
    expect((await running.host.getAutomationScript({ caller: ANN, scriptId: script.id })).revision).toBe(1);
  });

  test.each(["name", "manifest", "source"] as const)("changing %s creates an immutable revision; exact save is a no-op", async (field) => {
    const { host } = await startServer();
    const { session } = await host.createSession({ caller: ANN });
    const script = await host.createAutomationScript({ caller: ANN, sessionId: session.id, ...body });
    const changed = { ...body, ...(field === "name" ? { name: "renamed" } : field === "manifest" ? { manifest: { apiVersion: 1 as const, language: "javascript" as const } } : { source: "// changed" }) };
    const next = await host.updateAutomationScript({ caller: ANN, scriptId: script.id, expectedRevision: 1, ...changed });
    expect((await host.updateAutomationScript({ caller: ANN, scriptId: script.id, expectedRevision: 2, ...changed })).revision).toBe(2);
    expect(next.sourceSha256 === script.sourceSha256).toBe(field !== "source");
    expect((await host.getAutomationScript({ caller: ANN, scriptId: script.id, revision: 1 })).manifest.language).toBe("typescript");
  });

  test("pagination is session scoped and excludes tombstones", async () => {
    const { host } = await startServer();
    const { session } = await host.createSession({ caller: ANN });
    const foreign = await host.createSession({ caller: ANN });
    const create = (sessionId: string) => host.createAutomationScript({ caller: ANN, sessionId, ...body });
    const scripts = [await create(session.id), await create(session.id), await create(session.id)];
    await create(foreign.session.id);
    await host.deleteAutomationScript({ caller: ANN, scriptId: scripts[1]!.id, expectedRevision: 1 });
    const first = await host.listAutomationScripts({ caller: ANN, sessionId: session.id, limit: 1 });
    const second = await host.listAutomationScripts({ caller: ANN, sessionId: session.id, limit: 1, cursor: first.nextCursor! });
    expect([...first.items, ...second.items].map((item) => item.id).sort()).toEqual([scripts[0]!.id, scripts[2]!.id].sort());
    expect(second.nextCursor).toBeNull();
  });

  test.each(["update", "delete"] as const)("rollback of %s preserves current source and committed events", async (operation) => {
    const { host } = await startServer();
    const { session } = await host.createSession({ caller: ANN });
    const script = await host.createAutomationScript({ caller: ANN, sessionId: session.id, ...body });
    const bus = await host.bus();
    const head = await bus.head();
    await expect(host.withEnv(async (env) => {
      const input = { caller: ANN, scriptId: script.id, expectedRevision: 1 };
      if (operation === "update") await updateAutomationScript(env, { ...input, ...body, source: "rolled back" });
      else await deleteAutomationScript(env, input);
      throw new Error("rollback fixture");
    })).rejects.toThrow("rollback fixture");
    expect((await host.getAutomationScript({ caller: ANN, scriptId: script.id })).source).toBe(body.source);
    expect((await bus.read([EventType.AutomationScriptChanged], head, 200)).events).toEqual([]);
  });

  test("authorized event replay hides another session owner's catalogue facts", async () => {
    const { host } = await startServer();
    const { session } = await host.createSession({ caller: ANN });
    const bus = await host.bus();
    const head = await bus.head();
    await host.createAutomationScript({ caller: ANN, sessionId: session.id, ...body });
    expect((await host.readEvents({ caller: BOB, types: [EventType.AutomationScriptChanged], after: head })).events).toEqual([]);
    expect((await host.readEvents({ caller: ANN, types: [EventType.AutomationScriptChanged], after: head })).events).toHaveLength(1);
  });

  test.each([
    ["multibyte source over byte cap", { source: "é".repeat(AUTOMATION_SOURCE_MAX_BYTES / 2) + "a" }, 422],
    ["invalid UTF-8 surrogate", { source: "\ud800" }, 422],
    ["NUL in name", { name: "bad\0name" }, 422],
    ["unsupported manifest", { manifest: { api_version: 2, language: "typescript" } }, 400],
    ["caller-supplied tenant", { tenant: "other" }, 400],
  ] as const)("REST refuses %s before persisting", async (_name, patch, status) => {
    const running = await startServer();
    const { session } = await running.host.createSession({ caller: ANN });
    const result = await call(running, "POST", root, { body: { session_id: session.id, name: body.name, source: body.source, manifest: { api_version: 1, language: "typescript" }, ...patch } });
    expect(result.status).toBe(status);
    expect((await running.host.listAutomationScripts({ caller: ANN, sessionId: session.id })).items).toEqual([]);
  });

  test.each([Scope.AutomationRead, Scope.AutomationWrite])("the %s scope cannot widen into the other catalogue authority", async (scope) => {
    const running = await startServer();
    const { session } = await running.host.createSession({ caller: ANN });
    const script = await running.host.createAutomationScript({ caller: ANN, sessionId: session.id, ...body });
    const caller = { caller: ANN, tenant: "default", scopes: [scope] };
    const reading = await running.server.dispatch({ method: "automation.scripts.get", caller, params: { script_id: script.id } });
    const writing = await running.server.dispatch({ method: "automation.scripts.delete", caller, params: { script_id: script.id, expected_revision: 1 } });
    expect([reading.ok, writing.ok]).toEqual(scope === Scope.AutomationRead ? [true, false] : [false, true]);
  });

  test("deleting the owning session removes catalogue authority, including historical reads", async () => {
    const { host } = await startServer();
    const { session } = await host.createSession({ caller: ANN });
    const script = await host.createAutomationScript({ caller: ANN, sessionId: session.id, ...body });
    await host.deleteSession({ caller: ANN, sessionId: session.id });
    expect(await code(host.getAutomationScript({ caller: ANN, scriptId: script.id, revision: 1 }))).toBe(AiErrorCode.AutomationScriptNotFound);
  });
});
