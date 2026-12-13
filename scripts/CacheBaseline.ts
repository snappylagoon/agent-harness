// Prompt-cache baseline (docs/specs/CACHE_IMPROVEMENT_PLAN.md, phase C0): an N turn session against a real model, one row per turn.
//
//   bun scripts/CacheBaseline.ts <model> [turns=10] [stepTimeoutSeconds=180] [db=examples/.cache-baseline.db]
//   e.g. AWS_PROFILE=root-dev AWS_REGION=eu-west-1 bun scripts/CacheBaseline.ts bedrock-eu:eu.anthropic.claude-haiku-5-5 10
//
// The model is a catalogue address, `<provider id>:<offering id>` (config/model_providers.yaml); a bare `bedrock:` is no provider.
// It needs the provider's credentials in the environment (AWS for Bedrock). It is not part of any test.
// A turn that spent no tokens at all failed (the model was refused or the call errored): it is counted, and the script exits 1. Each turn prints its elapsed
// seconds; a turn that takes longer than the timeout prints `STALE: <step>` and the script exits 1 (AGENTS.md: no silent hangs).
// Columns: cacheRead, cacheWrite and uncached input are the turn's token counts (`inputTokens` is the uncached input), hit = `cacheHitRate`.
// Turn 1 is expected to write and read nothing; from turn 2 on `hit` should be high and nearly all of the input should be cacheRead.
// A unique label in the system text keeps a prompt another run already cached from satisfying the check.

import { existsSync, rmSync } from "node:fs";

import { AiAgent, AiHarnessRegistry } from "@agent-harness/agent";
import { AiCallerSchema, HARNESS_NAME, cacheHitRate, systemClock } from "@agent-harness/core";
import { registerHarnesses } from "@agent-harness/harnesses";
import { MULTI_PROCESS, openStorage } from "@agent-harness/storage";
import { StaticAgentSource, newSession, newSessionTimeline, newSessionType } from "@agent-harness/sessions";
import { createSessionEnv, executeTurn, startTurn } from "@agent-harness/sessions/services";

const [model = "", turnsArg = "10", timeoutArg = "180", path = "examples/.cache-baseline.db"] = process.argv.slice(2);
if (model === "") {
  console.error("usage: bun scripts/CacheBaseline.ts <model> [turns=10] [stepTimeoutSeconds=180] [db]");
  process.exit(2);
}
const turns = Number(turnsArg);
const timeoutMs = Number(timeoutArg) * 1000;
const started = Date.now();
const elapsed = (): string => `${((Date.now() - started) / 1000).toFixed(1)}s`;

/** A step that does not finish in time is stale: say which, and stop. */
async function within<T>(step: string, work: PromiseLike<T>): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const stale = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      console.error(`STALE: ${step} (no result after ${timeoutArg}s)`);
      reject(new Error(`STALE: ${step}`));
    }, timeoutMs);
  });
  try {
    return await Promise.race([work, stale]);
  } finally {
    clearTimeout(timer);
  }
}

for (const file of [path, `${path}-wal`, `${path}-shm`]) {
  if (existsSync(file)) {
    rmSync(file);
  }
}
const storage = await within("open storage", openStorage(`libsql:${path}`, { clock: systemClock, ...MULTI_PROCESS }));
await storage.createSchema();
const uow = await storage.unitOfWork();
await uow.sessionTypes.add(newSessionType({ code: "chat", name: "Chat" }));
const session = newSession({ agentRef: "agent", sessionType: "chat", ownerId: "ann" });
await uow.sessions.add(session);
const timeline = newSessionTimeline({ sessionId: session.id });
await uow.timelines.add(timeline);
session.activeTimelineId = timeline.id;
await uow.sessions.save(session);
await uow.commit();
console.log(`[${elapsed()}] session ${session.id} on ${model}, ${turns} turns`);

// A system text long enough to pass the model's minimum cacheable size (1024 tokens on most Bedrock Claude models).
const label = `cache-baseline-${Date.now().toString(36)}`;
const padding = Array.from({ length: 120 }, (_, n) => `Rule ${n + 1} of ${label}: answer in one short sentence and never repeat the question.`).join("\n");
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
        harness: registry.build(HARNESS_NAME, { cwd: process.cwd(), model }),
        instructions: `Be brief.\n${padding}`,
        settings: { generation: { text: { maxOutputTokens: 200 } } },
      }),
  ),
});
const caller = AiCallerSchema.parse({ id: "ann" });

console.log("turn | cacheRead | cacheWrite | uncachedIn |   hit | elapsed");
const rows: number[] = [];
let failedTurns = 0;
for (let n = 1; n <= turns; n += 1) {
  const begun = Date.now();
  const message = `Question ${n}: name one fact about the number ${n * 7}.`;
  const turn = await within(`turn ${n} start`, startTurn(env, { caller, sessionId: session.id, message }));
  await uow.commit();
  const done = await within(`turn ${n} run`, executeTurn(env, { turnId: turn.turn.id, worker: `pid-${process.pid}` }));
  await uow.commit();
  const usage = { inputTokens: done.turn.inputTokens, cacheReadTokens: done.turn.cacheReadTokens, cacheWriteTokens: done.turn.cacheWriteTokens };
  const hit = cacheHitRate(usage);
  rows.push(hit);
  if (usage.inputTokens + usage.cacheReadTokens + usage.cacheWriteTokens === 0) {
    failedTurns += 1;
  }
  console.log(
    `${String(n).padStart(4)} | ${String(usage.cacheReadTokens).padStart(9)} | ${String(usage.cacheWriteTokens).padStart(10)} | ${String(usage.inputTokens).padStart(10)} | ${(hit * 100).toFixed(0).padStart(4)}% | ${((Date.now() - begun) / 1000).toFixed(1)}s (total ${elapsed()})`,
  );
}
if (failedTurns > 0) {
  console.error(`FAILED: ${failedTurns} of ${turns} turns spent no tokens (see the lines above); the hit rate below is not a measurement`);
  process.exitCode = 1;
}
const later = rows.slice(1);
console.log(`[${elapsed()}] done: mean hit rate from turn 2 on ${later.length === 0 ? "n/a" : `${((later.reduce((sum, hit) => sum + hit, 0) / later.length) * 100).toFixed(0)}%`}`);
