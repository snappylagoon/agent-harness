import { goldenLabel } from "../support/Titles";
import { afterAll, expect } from "bun:test";

import { AiMemoryRecalledExtension } from "@agent-harness/agent/records/Recall";
import { aiMessageExtensions } from "@agent-harness/core/Messages";
import { ENDPOINT_KINDS } from "@agent-harness/core/operations/Names";
import { MEMORY_VISIBILITY } from "@agent-harness/core/operations/Options";
import { SessionTurnState } from "@agent-harness/sessions/records/Turn";

import { defineManifest } from "../support/Manifest";
import { openRecallHost } from "./AgentHost";
import { BEDROCK_MODELS, aspect } from "../support/Settings";
import { GOLDEN_TIMEOUT_MS, ask, configureSessionType, liveDescribe, liveTest, logUsage, pollUntil, verify } from "./Support";
import type { GoldenHost } from "./Support";

// G03c (plan section 2): memory.resolve on pairs of facts of one owner, and the negative recall (an unrelated question gets no fact).
// The judge is a model, so no row is a rule of its own: the table has a pass-rate floor. Resolve is a tenant background run (no session,
// no turn), so the result read here is what it wrote on the facts: the cluster a new fact joined, never the judge's words.
const PASS_FLOOR = 0.8;
const KIND = "preference";
const HELLO = "Hello.";

/** The runs of memory.resolve have no session, so the manifest only holds the sessions' journals to the order rules. */
export const manifest = defineManifest({ id: "G03c", tier: "live", cost: "cents" });

type Outcome = "same" | "new" | "nothing_recalled";
type Row = { readonly name: string; readonly first: string; readonly second: string; readonly expected: Outcome };

/** Unambiguous pairs: a restatement the judge must join (`same`, including the band where the judge is asked), and facts that differ (`new`). */
const PAIRS: readonly Row[] = [
  { name: "a verbatim restatement joins", first: "My favourite colour is green.", second: "Green is my favourite colour.", expected: "same" },
  { name: "a paraphrase in the asked band joins", first: "I work as a nurse at the Acme hospital.", second: "I am a nurse at Acme hospital.", expected: "same" },
  { name: "an unrelated fact stays apart", first: "I live in Lisbon.", second: "My dog is called Rex.", expected: "new" },
  { name: "a fact on the same subject with another meaning stays apart", first: "I am allergic to peanuts.", second: "I prefer tea over coffee.", expected: "new" },
  { name: "an unrelated question recalls nothing", first: "I keep three pelicans.", second: "What is the capital of France?", expected: "nothing_recalled" },
];

let world: { readonly golden: GoldenHost; readonly sessions: string[] } | null = null;

afterAll(async () => {
  await world?.golden.dispose();
});

async function open(): Promise<NonNullable<typeof world>> {
  if (world === null) {
    const golden = await openRecallHost(manifest.id);
    const base = aspect.memory();
    const operations = {
      ...(base["operations"] as Record<string, unknown>),
      resolve: { enabled: true, executors: [{ endpoint: ENDPOINT_KINDS.Chat, model: BEDROCK_MODELS.Haiku55 }] },
    };
    await configureSessionType(golden, { memory: { ...base, operations, options: { visibility: MEMORY_VISIBILITY.Owner } } });
    world = { golden, sessions: [] };
  }
  return world;
}

/** A session of the owner with one finished turn (a fact needs a turn to stand on). */
async function session(w: NonNullable<typeof world>, message = HELLO): Promise<string> {
  const { session: made } = await w.golden.host.createSession({ caller: w.golden.caller });
  w.sessions.push(made.id);
  expect((await ask(w.golden, made.id, message)).state).toBe(SessionTurnState.FinalAnswer);
  return made.id;
}

/** Add a fact by hand and let the embedder resolve it (a drain is the loop's tick, run now: no sleeps). */
async function plant(w: NonNullable<typeof world>, sessionId: string, statement: string): Promise<string> {
  const { host, caller } = w.golden;
  const { memory } = await host.addMemory({ caller, sessionId, kind: KIND, statement });
  await pollUntil(`the fact ${memory.id} is resolved`, async () => {
    await host.drain();
    const { items } = await host.listMemory({ caller, sessionId });
    return items.find((fact) => fact.id === memory.id)?.clusterId ?? null;
  });
  return memory.id;
}

async function clusterOf(w: NonNullable<typeof world>, sessionId: string, memoryId: string): Promise<string | null> {
  const { items } = await w.golden.host.listMemory({ caller: w.golden.caller, sessionId });
  return items.find((fact) => fact.id === memoryId)?.clusterId ?? null;
}

async function run(w: NonNullable<typeof world>, row: Row): Promise<Outcome> {
  const a = await session(w);
  if (row.expected === "nothing_recalled") {
    await plant(w, a, row.first);
    const c = await session(w, row.second);
    const { items } = await w.golden.host.getTranscript({ caller: w.golden.caller, sessionId: c });
    const injected = items.flatMap((item) => item.messages).flatMap((stored) => aiMessageExtensions(stored.message, AiMemoryRecalledExtension));
    return injected.every((record) => record.facts.length === 0) ? "nothing_recalled" : "new";
  }
  const first = await plant(w, a, row.first);
  const b = await session(w);
  const second = await plant(w, b, row.second);
  const joined = (await clusterOf(w, a, first)) === (await clusterOf(w, b, second));
  return joined ? "same" : "new";
}

liveDescribe(goldenLabel("G03c"), () => {
  liveTest(
    "the pairs and the negative recall pass at the floor (not one by one)",
    async () => {
      const w = await open();
      const passed: string[] = [];
      for (const row of PAIRS) {
        const got = await run(w, row);
        process.stderr.write(`golden G03c ${row.name}: expected=${row.expected} got=${got}\n`);
        if (got === row.expected) {
          passed.push(row.name);
        }
      }
      expect(passed.length / PAIRS.length).toBeGreaterThanOrEqual(PASS_FLOOR);
      await verify(w.golden, w.sessions, manifest);
      await logUsage(w.golden, manifest, "resolve", w.sessions);
    },
    GOLDEN_TIMEOUT_MS * 4,
  );
});
