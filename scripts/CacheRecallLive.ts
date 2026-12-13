// Live check that memory recall keeps the previous turn's prompt cache warm (docs/specs/CACHE_IMPROVEMENT_PLAN.md, C3).
//
//   bun scripts/CacheRecallLive.ts <model> [turns=8] [stepTimeoutSeconds=120] [db=examples/.cache-recall-live.db]
//   e.g. AWS_PROFILE=root-dev AWS_REGION=eu-west-1 AWS_DEFAULT_REGION=eu-west-1 bun scripts/CacheRecallLive.ts bedrock-eu:eu.anthropic.claude-haiku-5-5 8
//
// One session of the `chat` graph with recall on (`operations.memory.operations.recall: { enabled, options: { judge: false } }`: no judge, so no extra model call), the
// session's own facts seeded by hand (three per topic, four topics) and every turn's message naming one topic, so recall injects that topic's
// facts on every turn. Search is lexical (no embedder). The system text is padded just over the model's cache minimum, so the recalled body
// is a visible share of the prompt.
// Per turn: cacheRead, cacheWrite, uncached input, whether recall injected, and from turn 2 on
//   reread = cacheRead(N) / (cacheRead(N-1) + cacheWrite(N-1))   how much of what the previous turn had in cache this turn read again
//   lost   = (cacheRead(N-1) + cacheWrite(N-1)) - cacheRead(N)   tokens the previous turn cached that this turn did not read
// The hit rate is computed inline (no helper), so this one file runs unchanged on an older commit.
// Exit 1: a turn spent no tokens, or recall never injected. A step that takes longer than the timeout prints `STALE: <step>` and exits 1.

import { existsSync, rmSync } from "node:fs";

import { AiAgent, AiAgentEventKind, AiHarnessRegistry } from "@agent-harness/agent";
import { AiMemoryRecalledExtension } from "@agent-harness/agent/records/Recall";
import { type AiMessage, AiCallerSchema, HARNESS_NAME, aiMessageExtensions, systemClock } from "@agent-harness/core";
import { registerHarnesses } from "@agent-harness/harnesses";
import { MULTI_PROCESS, openStorage } from "@agent-harness/storage";
import { StaticAgentSource, newSession, newSessionTimeline, newSessionType } from "@agent-harness/sessions";
import { graphKind } from "@agent-harness/sessions/graphs/index";
import { newSessionMemory, newSessionTurn, newSessionTypeSettings } from "@agent-harness/sessions/records/index";
import { createSessionEnv, executeTurn, startTurn } from "@agent-harness/sessions/services";

const [model = "", turnsArg = "8", timeoutArg = "120", path = "examples/.cache-recall-live.db"] = process.argv.slice(2);
if (model === "") {
  console.error("usage: bun scripts/CacheRecallLive.ts <model> [turns=8] [stepTimeoutSeconds=120] [db]");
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

function cleanDb(): void {
  for (const file of [path, `${path}-wal`, `${path}-shm`]) {
    if (existsSync(file)) {
      try {
        rmSync(file);
      } catch {
        // still open on Windows until the process ends: the next run removes it
      }
    }
  }
}

// Four topics of four distinctive words each; a turn names one topic's words, so that topic's facts are found (lexical relevance 0.4 or more).
const topics = [
  ["zebra", "migration", "quartz", "scheduler"],
  ["falcon", "billing", "ledger", "reconciliation"],
  ["walrus", "telemetry", "pipeline", "retention"],
  ["otter", "firmware", "bootloader", "signing"],
];
const factsOf = (words: string[]): string[] =>
  [
    "owner and deadline",
    "rollout order and rollback",
    "known risks and monitoring",
  ].map(
    (aspect, i) =>
      `Project note ${i + 1} on the ${words.join(" ")} work, ${aspect}: the ${words[0]} team agreed that the ${words[1]} change ships behind a flag, the ${words[2]} stays frozen until the ${words[3]} review is signed off, and every step is logged in the shared runbook so that another engineer can repeat or undo it without asking anyone.`,
  );

cleanDb();
const storage = await within("open storage", openStorage(`libsql:${path}`, { clock: systemClock, ...MULTI_PROCESS }));
let session!: ReturnType<typeof newSession>;
let outcome = 0;
try {
  await storage.createSchema();
  const uow = await storage.unitOfWork();
  await uow.sessionTypes.add(newSessionType({ code: "chat", name: "Chat" }));
  // recall on, judge off (no extra model call), the session's own facts only, search by words (no embedder)
  await uow.sessionTypes.addSettings(
    newSessionTypeSettings({
      sessionType: "chat",
      version: 1,
      config: { operations: { memory: { enabled: false, operations: { recall: { enabled: true, options: { judge: false } } } } } } as never,
      runtime: { graph: "chat", harness: null },
    }),
  );
  session = newSession({ agentRef: "agent", sessionType: "chat", ownerId: "ann" });
  await uow.sessions.add(session);
  const timeline = newSessionTimeline({ sessionId: session.id });
  await uow.timelines.add(timeline);
  session.activeTimelineId = timeline.id;
  await uow.sessions.save(session);
  // the facts' source turn lives in a second session, so it is never one of the turns this session is handed (the gate drops those)
  const origin = newSession({ agentRef: "agent", sessionType: "chat", ownerId: "ann" });
  await uow.sessions.add(origin);
  const originTimeline = newSessionTimeline({ sessionId: origin.id });
  await uow.timelines.add(originTimeline);
  origin.activeTimelineId = originTimeline.id;
  await uow.sessions.save(origin);
  const source = newSessionTurn({ sessionId: origin.id, originTimelineId: originTimeline.id, depth: 1 });
  await uow.turns.add(source);
  await uow.timelines.append({ timelineId: originTimeline.id, turnId: source.id, depth: 1 });
  let seeded = 0;
  for (const words of topics) {
    for (const statement of factsOf(words)) {
      await uow.memories.add(
        newSessionMemory({
          sessionId: session.id,
          timelineId: timeline.id,
          sourceTurnId: source.id,
          kind: "fact",
          statement,
          tenant: session.tenant,
          agentRef: session.agentRef,
          sessionType: session.sessionType,
          ownerId: session.ownerId,
        }),
      );
      seeded += 1;
    }
  }
  await uow.commit();
  console.log(`[${elapsed()}] session ${session.id} on ${model}, ${turns} turns, ${seeded} facts seeded`);

  // a system text just over the model's cache minimum (512 tokens on Haiku 5.5, 1024 on most others), with a unique label
  const label = `cache-recall-${Date.now().toString(36)}`;
  const padding = Array.from({ length: 24 }, (_, n) => `Rule ${n + 1} of ${label}: answer in one short sentence and never repeat the question.`).join("\n");
  const registry = registerHarnesses(AiHarnessRegistry.default());
  let injected = 0;
  let injectedNow = false;
  const env = createSessionEnv({
    uow,
    clock: systemClock,
    heartbeatSeconds: 0,
    agents: new StaticAgentSource((_session, config, commit) => {
      const agent = new AiAgent("agent", {
        model,
        commit,
        harness: registry.build(HARNESS_NAME, { cwd: process.cwd(), model }),
        graph: graphKind("chat")?.graphFor?.(config) ?? null,
        instructions: `Be brief.\n${padding}`,
        settings: { generation: { text: { maxOutputTokens: 200 } } },
      });
      agent.onEvent((event) => {
        // the facts recall chose are a record in the turn's transcript: a message appended with the `memory_recalled` extension
        const seen = event as unknown as { kind: string; message?: AiMessage };
        if (seen.kind === AiAgentEventKind.MessageAppended && seen.message !== undefined) {
          if (aiMessageExtensions(seen.message, AiMemoryRecalledExtension).some((record) => record.facts.length > 0)) {
            injectedNow = true;
          }
        }
      });
      return agent;
    }),
  });
  const caller = AiCallerSchema.parse({ id: "ann" });

  console.log("turn | cacheRead | cacheWrite | uncachedIn |   hit | recall | reread |  lost | elapsed");
  const rows: { read: number; write: number; hit: number }[] = [];
  const rereads: number[] = [];
  let failedTurns = 0;
  for (let n = 1; n <= turns; n += 1) {
    const begun = Date.now();
    injectedNow = false;
    const words = topics[(n - 1) % topics.length] ?? [];
    const message = `Turn ${n}, about the ${words.join(" ")} work: what is the status?`;
    const turn = await within(`turn ${n} start`, startTurn(env, { caller, sessionId: session.id, message }));
    await uow.commit();
    const done = await within(`turn ${n} run`, executeTurn(env, { turnId: turn.turn.id, worker: `pid-${process.pid}` }));
    await uow.commit();
    const input = done.turn.inputTokens;
    const read = done.turn.cacheReadTokens;
    const write = done.turn.cacheWriteTokens;
    const total = input + read + write;
    const hit = total === 0 ? 0 : read / total;
    if (total === 0) {
      failedTurns += 1;
    }
    if (injectedNow) {
      injected += 1;
    }
    const previous = rows[n - 2];
    let reread = "     -";
    let lost = "    -";
    if (previous !== undefined && previous.read + previous.write > 0) {
      const had = previous.read + previous.write;
      rereads.push(read / had);
      reread = `${((read / had) * 100).toFixed(0).padStart(5)}%`;
      lost = String(had - read).padStart(5);
    }
    rows.push({ read, write, hit });
    console.log(
      `${String(n).padStart(4)} | ${String(read).padStart(9)} | ${String(write).padStart(10)} | ${String(input).padStart(10)} | ${(hit * 100).toFixed(0).padStart(4)}% | ${(injectedNow ? "yes" : "no").padStart(6)} | ${reread} | ${lost} | ${((Date.now() - begun) / 1000).toFixed(1)}s (total ${elapsed()})`,
    );
  }
  if (failedTurns > 0) {
    console.error(`FAILED: ${failedTurns} of ${turns} turns spent no tokens (see the lines above); the numbers are not a measurement`);
    outcome = 1;
  }
  if (injected === 0) {
    console.error("FAILED: recall never injected a fact (no memory.recalled event with chosen facts); the numbers say nothing about recall");
    outcome = 1;
  } else if (injected < turns) {
    console.error(`WARNING: recall injected on ${injected} of ${turns} turns only`);
  }
  const mean = (values: number[]): string => (values.length === 0 ? "n/a" : `${((values.reduce((sum, v) => sum + v, 0) / values.length) * 100).toFixed(1)}%`);
  console.log(`[${elapsed()}] done: recall injected on ${injected} of ${turns} turns; mean hit rate from turn 2 on ${mean(rows.slice(1).map((r) => r.hit))}; mean reread from turn 2 on ${mean(rereads)}`);
} finally {
  await storage.close?.();
  cleanDb();
}
process.exit(outcome);
