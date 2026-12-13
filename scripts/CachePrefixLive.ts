// Live check of the prefix cache points and the 1-hour lifetime (docs/specs/CACHE_IMPROVEMENT_PLAN.md, phase C5).
//
//   AWS_PROFILE=apex-dev AWS_REGION=eu-west-1 bun scripts/CachePrefixLive.ts <model> <mode> [gapSeconds=0] [stepTimeoutSeconds=120] [db]
//   mode: `default` (one cache point at the end of the last user message), `prefix` (+ a point after the tools and the system
//         block), `prefix-1h` (the same, asking for the 1-hour lifetime).
//
// One agent with 12 tools and a long system text, so both prefix points are over the model's minimum cacheable size, run as
//   session A, turn 1 and turn 2; a pause of `gapSeconds` (printed every 30 s); session A, turn 3; then a NEW session B, turn 1
// with the same system text and tools. Read the rows like this:
//   - A2 reads what A1 wrote: the ordinary hit (every mode).
//   - B1 reads the tools and the system text only if a point sat after them when A1 wrote (`prefix`, `prefix-1h`): the value of the
//     prefix points for a session that shares the agent's text. In `default` B1 reads nothing, its first message differs.
//   - A3 after a pause longer than 5 minutes (`gapSeconds` 330) reads only with `prefix-1h`: the value of the lifetime.
// Each mode uses its own unique label in the system text, so no mode (and no earlier run) can read another's cache.
// It is not part of any test. A step that does not finish in time prints `STALE: <step>` and exits 1 (AGENTS.md); a turn that
// spent no tokens is counted and exits 1.

import { existsSync, rmSync } from "node:fs";

import { z } from "zod";

import { AiAgent, AiHarnessRegistry, AiToolAccess, tool } from "@agent-harness/agent";
import { AiCacheTtl, AiCallerSchema, HARNESS_NAME, systemClock } from "@agent-harness/core";
import { registerHarnesses } from "@agent-harness/harnesses";
import { MULTI_PROCESS, openStorage } from "@agent-harness/storage";
import { StaticAgentSource, newSession, newSessionTimeline, newSessionType } from "@agent-harness/sessions";
import { createSessionEnv, executeTurn, startTurn } from "@agent-harness/sessions/services";

const MODES = ["default", "prefix", "prefix-1h"] as const;
type Mode = (typeof MODES)[number];

const [model = "", modeArg = "", gapArg = "0", timeoutArg = "120", path = "examples/.cache-prefix-live.db"] = process.argv.slice(2);
const mode = MODES.find((candidate) => candidate === modeArg);
if (model === "" || mode === undefined) {
  console.error(`usage: bun scripts/CachePrefixLive.ts <model> <${MODES.join("|")}> [gapSeconds=0] [stepTimeoutSeconds=120] [db]`);
  process.exit(2);
}
const chosen: Mode = mode;
const gapSeconds = Number(gapArg);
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

async function newChat(): Promise<string> {
  const session = newSession({ agentRef: "agent", sessionType: "chat", ownerId: "ann" });
  await uow.sessions.add(session);
  const timeline = newSessionTimeline({ sessionId: session.id });
  await uow.timelines.add(timeline);
  session.activeTimelineId = timeline.id;
  await uow.sessions.save(session);
  await uow.commit();
  return session.id;
}

// 12 tools whose definitions alone pass the model's smallest cache minimum (512 tokens on Haiku 5.5): the tool point is skipped
// when the tool prefix is certainly too small, so a tiny tool list would test nothing.
const TOPICS = ["weather", "currency", "calendar", "units", "timezone", "stocks", "maps", "recipes", "flights", "sports", "movies", "books"];
const tools = TOPICS.map((topic) =>
  tool({
    name: `lookup_${topic}`,
    description: `Look up ${topic} information for the person. Use it only when they explicitly ask about ${topic} and name the exact item, place or date to look up. Never guess missing details: ask first. The result is a short text with the answer and its source, in the language of the question. This tool never changes anything and never needs approval. Do not call it for general knowledge questions that you can answer from memory, and never call it more than once for the same question.`,
    input: z.object({
      query: z.string().describe(`What to look up about ${topic}, in a few words, with every name, place or date the person gave`),
      language: z.string().optional().describe("The language code the answer is wanted in, for example en or pt; the language of the question when left out"),
      detail: z.enum(["short", "full"]).optional().describe("short for one sentence, full for a paragraph with the source"),
    }),
    access: AiToolAccess.Read,
    run: ({ query }) => ({ answer: `No data for ${query}` }),
  }),
);

// A system text long enough for the system point to pass the minimum on its own.
const label = `cache-prefix-${mode}-${Date.now().toString(36)}`;
const padding = Array.from({ length: 120 }, (_, n) => `Rule ${n + 1} of ${label}: answer in one short sentence, never call a tool and never repeat the question.`).join("\n");
const registry = registerHarnesses(AiHarnessRegistry.default());
const generation = {
  text: { maxOutputTokens: 200 },
  ...(mode === "default" ? {} : { cachePrefixPoints: true }),
  ...(mode === "prefix-1h" ? { cacheTtl: AiCacheTtl.OneHour } : {}),
};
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
        tools,
        settings: { generation },
      }),
  ),
});
const caller = AiCallerSchema.parse({ id: "ann" });

let failedTurns = 0;
async function runTurn(sessionId: string, name: string, n: number): Promise<void> {
  const begun = Date.now();
  const message = `Question ${n}: name one fact about the number ${n * 7}.`;
  const turn = await within(`${name} start`, startTurn(env, { caller, sessionId, message }));
  await uow.commit();
  const done = await within(`${name} run`, executeTurn(env, { turnId: turn.turn.id, worker: `pid-${process.pid}` }));
  await uow.commit();
  const { inputTokens, cacheReadTokens, cacheWriteTokens } = done.turn;
  if (inputTokens + cacheReadTokens + cacheWriteTokens === 0) {
    failedTurns += 1;
  }
  const hit = inputTokens + cacheReadTokens + cacheWriteTokens === 0 ? 0 : cacheReadTokens / (inputTokens + cacheReadTokens + cacheWriteTokens);
  console.log(
    `${chosen.padEnd(9)} | ${name.padEnd(4)} | ${String(cacheReadTokens).padStart(9)} | ${String(cacheWriteTokens).padStart(10)} | ${String(inputTokens).padStart(10)} | ${(hit * 100).toFixed(0).padStart(4)}% | ${((Date.now() - begun) / 1000).toFixed(1)}s (total ${elapsed()})`,
  );
}

console.log(`[${elapsed()}] ${mode} on ${model}: ${tools.length} tools, label ${label}, gap ${gapSeconds}s`);
console.log("mode      | turn | cacheRead | cacheWrite | uncachedIn |   hit | elapsed");
const a = await newChat();
await runTurn(a, "A1", 1);
await runTurn(a, "A2", 2);
for (let waited = 0; waited < gapSeconds; waited += 30) {
  console.log(`[${elapsed()}] waiting: ${waited}s of ${gapSeconds}s`);
  await new Promise((resolve) => setTimeout(resolve, Math.min(30, gapSeconds - waited) * 1000));
}
await runTurn(a, "A3", 3);
const b = await newChat();
await runTurn(b, "B1", 4);
if (failedTurns > 0) {
  console.error(`FAILED: ${failedTurns} turns spent no tokens (see the lines above); the table is not a measurement`);
  process.exitCode = 1;
}
// The database file stays (Windows keeps it locked until exit; the next run deletes it first).
console.log(`[${elapsed()}] done`);
