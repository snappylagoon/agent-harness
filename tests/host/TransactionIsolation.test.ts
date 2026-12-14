import { afterEach, expect, test } from "bun:test";
import { z } from "zod";
import { AiAgent } from "@agent-harness/agent";
import { LocalRuntime } from "@agent-harness/agent/tools/Local";
import { AiToolAccess } from "@agent-harness/agent/tools/Contract";
import type { TurnServices } from "@agent-harness/sessions";
import type { SessionEnv } from "@agent-harness/sessions/services";
import { deferred } from "@agent-harness/core";
import { EventType } from "@agent-harness/event-bus";
import { createSession } from "@agent-harness/sessions/services/Sessions";
import { ANN, cleanup, startServer } from "../api/Support";
import { ScriptedGenerator, answer, toolCall } from "../agent/EngineSupport";

afterEach(cleanup);

test.each(["commit", "rollback", "cancel"] as const)("overlapping requests own their %s and committed facts", async (ending) => {
  const { host } = await startServer();
  console.log(`isolation ${ending}: disposable host opened`);
  const bus = await host.bus();
  const before = await bus.head();
  console.log(`isolation ${ending}: committed bus baseline ${before}`);
  const staged = deferred<string>();
  const release = deferred();
  const writer = host.withEnv(async (env) => {
    const made = await createSession(env, { caller: ANN, agentRef: "agent", title: "staged isolation fixture" });
    staged.resolve(made.session.id);
    await release.promise;
    if (ending !== "commit") throw ending === "cancel" ? new DOMException("fixture canceled", "AbortError") : new Error("fixture rollback");
  }).then(() => "committed", (error) => { console.log(`isolation ${ending}: writer ended`, error.message); return "rolled_back"; });
  const id = await Promise.race([staged.promise, writer.then(() => { throw new Error("writer ended before staging"); })]);
  let readerEnded = false;
  const reader = host.withEnv(async (env) => await env.uow.sessions.get(id)).finally(() => { readerEnded = true; });
  const beside = host.createSession({ caller: ANN, title: "independent committed fixture" });
  const facts = bus.read([EventType.SessionCreated], before, 100);
  let waited = false;
  try {
    await Bun.sleep(30);
    waited = !readerEnded;
  } finally {
    release.resolve();
  }
  const outcome = await writer;
  const concurrentRead = await reader;
  const other = await beside;
  await facts;
  expect((await host.getSession({ caller: ANN, sessionId: other.session.id })).session.id).toBe(other.session.id);
  const committed = await bus.read([EventType.SessionCreated], before, 100);
  const after = await host.withEnv(async env => await env.uow.sessions.get(id));
  console.log(JSON.stringify({ ending, outcome, waited, concurrentRead: concurrentRead !== null, after: after !== null, fact: committed.events.some(event => event.subject === id) }));
  expect(outcome).toBe(ending === "commit" ? "committed" : "rolled_back");
  expect(concurrentRead?.id ?? null).toBe(ending === "commit" ? id : null);
  expect(after?.id ?? null).toBe(ending === "commit" ? id : null);
  expect(waited).toBe(true);
  expect(committed.events.some((event) => event.subject === id)).toBe(ending === "commit");
  expect(committed.events.some((event) => event.subject === other.session.id)).toBe(true);
});

test("a registered tool borrows its active journal without acquiring or settling another unit", async () => {
  let retained: TurnServices | undefined;
  let completed = false;
  let escaped: SessionEnv["uow"]["sessions"] | undefined;
  const { host } = await startServer({ agents: {
    async agentFor(_session, _config, options) {
      const services = options.services!;
      retained = services;
      const runtime = new LocalRuntime();
      runtime.tool({
        name: "echo", input: z.object({}), access: AiToolAccess.Read,
        run: async (_input, context) => {
          const scope = { sessionId: services.sessionId, turnId: services.turnId, signal: context.signal };
          await services.run(scope, async (env) => {
            expect((await env.uow.sessions.get(scope.sessionId))?.title).toBe("original");
            expect(() => env.uow.commit).toThrow("cannot settle");
            expect(env.openUnit).toBeNull();
            escaped = env.uow.sessions;
            await env.uow.sessions.setTitle(scope.sessionId, "committed callback", null);
          });
          expect(() => escaped!.get(scope.sessionId)).toThrow();
          completed = true;
          return "done";
        },
      });
      return new AiAgent("fixture", {
        model: "test:m", client: new ScriptedGenerator(toolCall("echo", {}), answer("done")),
        commit: options.commit, tools: runtime,
      });
    },
  } });
  const { session } = await host.createSession({ caller: ANN, title: "original" });
  const result = await host.generate({ caller: ANN, sessionId: session.id, message: "exercise callback" });
  expect(completed).toBe(true);
  expect((await host.getSession({ caller: ANN, sessionId: session.id })).session.title).toBe("committed callback");
  await expect(retained!.run({ sessionId: session.id, turnId: result.turn.id, signal: new AbortController().signal }, async () => undefined)).rejects.toThrow();
});
