import { afterEach, expect, test } from "bun:test";
import { SessionConfigSchema } from "@agent-harness/sessions/records/Settings";
import { updateSessionSettings } from "@agent-harness/sessions/services";
import type { SessionEnv } from "@agent-harness/sessions/services";
import { runSessionOperationApart } from "@agent-harness/sessions/services";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { AiCallerSchema } from "@agent-harness/core/Caller";
import { OPERATIONS } from "@agent-harness/core/operations/Names";
import { OperationRunStatus } from "@agent-harness/core/operations/Run";
import { createHost } from "@agent-harness/host";
import type { IHost } from "@agent-harness/host";
import { quietChat } from "./QuietChat";


const caller = AiCallerSchema.parse({ id: "quiet-chat" });
const BOUND_MS = 15_000;
const dirs: string[] = [];
const hosts: IHost[] = [];

afterEach(async () => {
  await Promise.all(hosts.splice(0).map((host) => host.dispose()));
  for (const dir of dirs.splice(0)) {
    try {
      rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
    } catch {
    }
  }
});

test.each([
  ["compaction.context", '{"summary":"We said hello.","left_out":"","keep_messages":[]}'],
  ["title.generate", '{"title":"Hello"}'],
] as const)("%s run by hand finishes while its unit holds the connection", async (operation, reply) => {
  const dir = mkdtempSync(join(tmpdir(), "host-manual-lease-"));
  dirs.push(dir);
  const host = await createHost({
    plugins: [
      { id: "storage", module: "@agent-harness/plugin-storage/Storage", options: { url: `libsql:${dir.replaceAll("\\", "/")}/host.db` } },
      { id: "fake", module: "@agent-harness/plugin-providers/Fake", options: { replies: ["hello", reply], cycle: false } },
      { id: "own", module: "@agent-harness/plugin-harnesses/AgentHarness" },
      { id: "router", module: "@agent-harness/plugin-harnesses/Router" },
    ] as never,
    agent: { model: "fake:scripted" },
    embedding: "none",
    loops: { embedding: false, files: false, recovery: false, turns: false } as never,
  });
  hosts.push(host);
  await quietChat(host);
  const { session } = await host.createSession({ caller });
  await host.generate({ caller, sessionId: session.id, message: "say hello" });

  let timer: ReturnType<typeof setTimeout> | undefined;
  const bound = new Promise<"hung">((resolve) => (timer = setTimeout(() => resolve("hung"), BOUND_MS)));
  const done = await Promise.race([host.runSessionOperation({ caller, sessionId: session.id, operation: OPERATIONS[operation].id }), bound]);
  clearTimeout(timer);
  expect(done).not.toBe("hung");
  expect((done as Awaited<ReturnType<IHost["runSessionOperation"]>>).run.status).toBe(OperationRunStatus.Ok);
}, 30_000);

test("a slow summary by hand leaves the connection free while the model answers", async () => {
  const dir = mkdtempSync(join(tmpdir(), "host-manual-slow-"));
  dirs.push(dir);
  const host = await createHost({
    plugins: [
      { id: "storage", module: "@agent-harness/plugin-storage/Storage", options: { url: `libsql:${dir.replaceAll("\\", "/")}/host.db` } },
      {
        id: "fake",
        module: "@agent-harness/plugin-providers/Fake",
        options: { replies: ["hello", { text: '{"summary":"We said hello.","left_out":"","keep_messages":[]}', delayMs: 4000 }], cycle: false },
      },
      { id: "own", module: "@agent-harness/plugin-harnesses/AgentHarness" },
      { id: "router", module: "@agent-harness/plugin-harnesses/Router" },
    ] as never,
    agent: { model: "fake:scripted" },
    embedding: "none",
    loops: { embedding: false, files: false, recovery: false, turns: false } as never,
  });
  hosts.push(host);
  await quietChat(host);
  const { session } = await host.createSession({ caller });
  await host.generate({ caller, sessionId: session.id, message: "say hello" });

  const running = host.runSessionOperation({ caller, sessionId: session.id, operation: OPERATIONS["compaction.context"].id });
  await new Promise((resolve) => setTimeout(resolve, 1000));
  const started = Date.now();
  await host.withEnv(async (env) => await env.uow.sessions.get(session.id));
  expect(Date.now() - started).toBeLessThan(2000);
  expect((await running).run.status).toBe(OperationRunStatus.Ok);
}, 30_000);

test("a summary by hand builds its agent with no unit held, so the agent source may read the database", async () => {
  const dir = mkdtempSync(join(tmpdir(), "host-manual-agent-"));
  dirs.push(dir);
  const host = await createHost({
    plugins: [
      { id: "storage", module: "@agent-harness/plugin-storage/Storage", options: { url: `libsql:${dir.replaceAll("\\", "/")}/host.db` } },
      { id: "fake", module: "@agent-harness/plugin-providers/Fake", options: { replies: ["hello", '{"summary":"We said hello.","left_out":"","keep_messages":[]}'], cycle: false } },
      { id: "own", module: "@agent-harness/plugin-harnesses/AgentHarness" },
      { id: "router", module: "@agent-harness/plugin-harnesses/Router" },
    ] as never,
    agent: { model: "fake:scripted" },
    embedding: "none",
    loops: { embedding: false, files: false, recovery: false, turns: false } as never,
  });
  hosts.push(host);
  await quietChat(host);
  const { session } = await host.createSession({ caller });
  await host.generate({ caller, sessionId: session.id, message: "say hello" });

  // Like a personality read: the agent source opens a unit of its own.
  const reading = async (env: SessionEnv): Promise<SessionEnv> => {
    const real = env.agents!;
    return { ...env, agents: { agentFor: async (...args) => { await host.withEnv(async () => undefined); return await real.agentFor(...args); } } };
  };
  const out = await runSessionOperationApart(
    (work) => host.withEnv(async (env) => await work(await reading(env))),
    { caller, sessionId: session.id, operation: OPERATIONS["compaction.context"].id },
  );
  expect(out.run.status).toBe(OperationRunStatus.Ok);
}, 30_000);

test("a summary by hand still runs when the session names a provider this profile does not have", async () => {
  const dir = mkdtempSync(join(tmpdir(), "host-manual-model-"));
  dirs.push(dir);
  const host = await createHost({
    plugins: [
      { id: "storage", module: "@agent-harness/plugin-storage/Storage", options: { url: `libsql:${dir.replaceAll("\\", "/")}/host.db` } },
      { id: "fake", module: "@agent-harness/plugin-providers/Fake", options: { replies: ["hello", '{"summary":"We said hello.","left_out":"","keep_messages":[]}'], cycle: false } },
      { id: "own", module: "@agent-harness/plugin-harnesses/AgentHarness" },
      { id: "router", module: "@agent-harness/plugin-harnesses/Router" },
    ] as never,
    agent: { model: "fake:scripted" },
    embedding: "none",
    loops: { embedding: false, files: false, recovery: false, turns: false } as never,
  });
  hosts.push(host);
  await quietChat(host);
  const { session } = await host.createSession({ caller });
  await host.generate({ caller, sessionId: session.id, message: "say hello" });
  const config = SessionConfigSchema.parse({ agent: { generation: { text: { model: "bedrock-eu:eu.anthropic.claude-sonnet-5-5" } } } });
  await host.withEnv((env) => updateSessionSettings(env, { caller, sessionId: session.id, config }));
  const out = await host.runSessionOperation({ caller, sessionId: session.id, operation: OPERATIONS["compaction.context"].id });
  expect(out.run.status).toBe(OperationRunStatus.Ok);
}, 30_000);
