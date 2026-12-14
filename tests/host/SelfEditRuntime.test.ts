import { afterEach, expect, spyOn, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createSelfEditRuntime } from "@agent-harness/host/selfedit/Runtime";
import type { SelfEditRuntime, SelfEditRuntimeOptions } from "@agent-harness/host/selfedit/Runtime";
import { AiCallerSchema } from "@agent-harness/core";
import { EventType } from "@agent-harness/event-bus";
import { bundledOptions } from "@agent-harness/api/Modules";
import * as sqlite from "storage-mikro-sqlite";
import { closeSourceWorkerResources } from "../../scripts/selfedit/SourceWorker";

const roots: string[] = [], runtimes: SelfEditRuntime[] = [];
afterEach(async () => { for (const runtime of runtimes.splice(0)) await runtime.close(); for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true }); });
function options(): SelfEditRuntimeOptions {
  const root = mkdtempSync(join(tmpdir(), "source-runtime-")); roots.push(root);
  return { ...bundledOptions(), modules: { ...bundledOptions().modules, "storage-mikro-sqlite": sqlite }, projects: join(root, "projects"), plugins: [
    { id: "clock", module: "@agent-harness/plugin-clock/System" },
    { id: "storage", module: "@agent-harness/plugin-storage/Storage", options: { url: `sqlite:${join(root, "source.db")}` } },
    { id: "models", module: "@agent-harness/plugin-models/Inline" },
    { id: "fake", module: "@agent-harness/plugin-providers/Fake", options: { replies: ["synthetic"], cycle: true } },
    { id: "own", module: "@agent-harness/plugin-harnesses/AgentHarness" },
    { id: "router", module: "@agent-harness/plugin-harnesses/Router" },
  ], agent: { model: "fake:scripted" }, secrets: { providers: ["env"], env: {} }, polling: { heartbeatSeconds: 0 } };
}
test("serverless source runtime keeps committed readers separate and closes every connection idempotently", async () => {
  const runtime = await createSelfEditRuntime(options()); runtimes.push(runtime);
  const caller = AiCallerSchema.parse({ id: "runtime-fixture" });
  const { session } = await runtime.host.createSession({ caller });
  await runtime.host.withEnv(async env => {
    const writer = env.uow;
    await using reader = await runtime.validationStorage.unitOfWork();
    expect(reader).not.toBe(writer);
    expect((await reader.sessions.get(session.id))?.id).toBe(session.id);
    await reader.commit();
    await using observer = await runtime.observerStorage.unitOfWork();
    expect(observer).not.toBe(reader); expect(observer).not.toBe(writer);
    await observer.commit();
  });
  const before = await runtime.bus.head();
  await runtime.host.withEnv(async env => {
    await runtime.bus.publish({ id: "rolled-back-runtime", type: EventType.SelfEditJobChanged, source: "fixture", subject: "fixture", data: {} }, env.uow);
    await env.uow.rollback();
  });
  expect(await runtime.bus.head()).toBe(before);
  await runtime.host.withEnv(async env => {
    await runtime.bus.publish({ id: "committed-runtime", type: EventType.SelfEditJobChanged, source: "fixture", subject: "fixture", data: {} }, env.uow);
    await env.uow.commit();
  });
  expect(await runtime.bus.head()).toBeGreaterThan(before);
  await Promise.all([runtime.close(), runtime.close()]);
  await expect(runtime.host.createSession({ caller })).rejects.toThrow();
}, 30000);
test.each(["network", "missing", "duplicate", "override"])("runtime refuses %s storage/config scope before boot", async kind => {
  const input = options(), rows = [...input.plugins];
  if (kind === "missing") rows.splice(1, 1);
  if (kind === "duplicate") rows.push({ ...rows[1]!, id: "second-storage" });
  if (kind === "network") rows[1] = { ...rows[1]!, options: { url: "postgres://synthetic.invalid/unused" } };
  await expect(createSelfEditRuntime({ ...input, plugins: rows, ...(kind === "override" ? { pluginOverrides: join(roots.at(-1)!, "overrides.json") } : {}) })).rejects.toThrow(kind === "override" ? "resolved_plugins" : "storage_scope");
});
test("runtime refuses an uninstalled driver and raw authorization callbacks before Host boot", async () => {
  const input = options(), modules = { ...input.modules }; delete modules["storage-mikro-sqlite"];
  await expect(createSelfEditRuntime({ ...input, modules })).rejects.toThrow("driver_not_installed");
  await expect(createSelfEditRuntime({ ...input, agent: { model: "fake:scripted", approver: async () => true } })).rejects.toThrow("configuration_not_serializable");
});

test("failed observer shutdown still closes the actual runtime Host and private readers", async () => {
  const runtime = await createSelfEditRuntime(options()); runtimes.push(runtime);
  const caller = AiCallerSchema.parse({ id: "close-fixture" }); let closed = 0;
  const validationClosed = spyOn(runtime.validationStorage, "close"), observationClosed = spyOn(runtime.observerStorage, "close");
  await expect(closeSourceWorkerResources({ close: async () => { throw new Error("synthetic_private_close_canary"); } }, { close: async () => { closed++; await runtime.close(); } })).rejects.toThrow("source_worker_cleanup_unconfirmed");
  expect(closed).toBe(1);
  await expect(runtime.host.createSession({ caller })).rejects.toThrow();
  expect(validationClosed).toHaveBeenCalledTimes(1); expect(observationClosed).toHaveBeenCalledTimes(1);
  validationClosed.mockRestore(); observationClosed.mockRestore();
}, 30000);
