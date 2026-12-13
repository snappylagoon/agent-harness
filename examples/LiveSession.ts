import { existsSync, rmSync } from "node:fs";

import { AiAgent, AiHarnessRegistry, aiAgentResponseOutputText } from "@agent-harness/agent";
import { HARNESS_NAME, AiCallerSchema, systemClock } from "@agent-harness/core";
import { registerHarnesses } from "@agent-harness/harnesses";
import { MULTI_PROCESS, openStorage } from "@agent-harness/storage";
import { newSession, newSessionTimeline, newSessionType, StaticAgentSource } from "@agent-harness/sessions";
import { createSessionEnv, executeTurn, startTurn } from "@agent-harness/sessions/services";

// Durability demo: two separate OS processes share one store: the default storage (MikroORM over a libSQL file) at <db>, or
// the one STORAGE_URL names.
//   bun examples/LiveSession.ts first  <model> <db>   creates the session and runs turn 1
//   bun examples/LiveSession.ts resume <model> <db> <sessionId>   a NEW process runs turn 2 from the stored history
const [phase = "first", model = "ollama:qwen3.5:9b", path = "examples/.live-session.db", existing] = process.argv.slice(2);
const caller = AiCallerSchema.parse({ id: "ann" });

if (phase === "first") {
  for (const file of [path, `${path}-wal`, `${path}-shm`]) {
    if (existsSync(file)) rmSync(file);
  }
}
const storageUrl = process.env["STORAGE_URL"];
const storage = await openStorage(storageUrl === undefined || storageUrl === "" ? `libsql:${path}` : storageUrl, {
  clock: systemClock,
  ...MULTI_PROCESS,
});
if (phase === "first") await storage.createSchema();
const uow = await storage.unitOfWork();

let sessionId = existing ?? "";
if (phase === "first") {
  await uow.sessionTypes.add(newSessionType({ code: "chat", name: "Chat" }));
  const session = newSession({ agentRef: "agent", sessionType: "chat", ownerId: "ann" });
  await uow.sessions.add(session);
  const timeline = newSessionTimeline({ sessionId: session.id });
  await uow.timelines.add(timeline);
  session.activeTimelineId = timeline.id;
  await uow.sessions.save(session);
  await uow.commit();
  sessionId = session.id;
}

// HARNESS (a registry name; default: our own loop), PROMPT and WORK (the CLI's working folder) come from the environment,
// so the Gherkin sessions feature can run every harness in two separate processes.
const harnessName = process.env["HARNESS"] ?? HARNESS_NAME;
const work = process.env["WORK"] ?? process.cwd();
const registry = registerHarnesses(AiHarnessRegistry.default());

const env = createSessionEnv({
  uow,
  clock: systemClock,
  heartbeatSeconds: 0,
  agents: new StaticAgentSource(
    (_session, _config, commit) =>
      new AiAgent("agent", {
        model,
        commit,
        harness: registry.build(harnessName, { cwd: work, model }),
        instructions: "Be brief.",
        settings: { generation: { text: { maxOutputTokens: 200 } } },
      }),
  ),
});

const message =
  process.env["PROMPT"] ??
  (phase === "first"
    ? "My favourite colour is teal and my cat is called Miso. Just acknowledge."
    : "What is my favourite colour and what is my cat called?");
const started = await startTurn(env, { caller, sessionId, message });
await uow.commit();
const done = await executeTurn(env, { turnId: started.turn.id, worker: `pid-${process.pid}` });
await uow.commit();

console.log(`[${phase}] pid=${process.pid} session=${sessionId}`);
console.log(`[${phase}] turn state=${done.turn.state} depth=${done.turn.depth} claimedBy=${done.turn.claimedBy}`);
console.log(`[${phase}] answer: ${aiAgentResponseOutputText(done.response).replace(/\s+/g, " ")}`);
console.log(`SESSION_ID=${sessionId}`);
