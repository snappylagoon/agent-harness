import { goldenLabel } from "../support/Titles";
import { afterAll, expect } from "bun:test";

import { AiAgentEventKind } from "@agent-harness/agent/events/Kinds";
import { OPERATIONS } from "@agent-harness/core/operations/Names";
import { OperationRunStatus } from "@agent-harness/core/operations/Run";
import { SearchMode } from "@agent-harness/core/SearchMode";
import { AiTurnOutcome } from "@agent-harness/agent/records/Outcome";

import { GOLDEN_TIMEOUT_MS, liveDescribe, liveTest, logUsage, memoryChangeCount, pollUntil, verify } from "../operations/Support";
import { defineManifest } from "../support/Manifest";
import { factVectors, plantFact } from "./RecallSupport";
import type { PlantedWorld } from "./RecallSupport";

// G09c (plan section 2): memory recall and session search find a planted fact by MEANING through the real Titan embedder; with the
// embedder off the keyword path still answers and says it is not semantic. Structure only: hits, flags, stored rows, never wording.
const EXTRACT = OPERATIONS["memory.extract"].id;

export const manifest = defineManifest({
  id: "G09c",
  tier: "live",
  cost: "cents",
  events: [{ kind: AiAgentEventKind.TurnEnded, min: 1, where: { field: "state", value: AiTurnOutcome.Completed } }],
  runs: [{ operation: EXTRACT, status: OperationRunStatus.Ok, min: 1 }],
});

let on: PlantedWorld | null = null;
let off: PlantedWorld | null = null;

afterAll(async () => {
  await on?.golden.dispose();
  await off?.golden.dispose();
});

liveDescribe(goldenLabel("G09c"), () => {
  liveTest(
    "with the embedder on, a paraphrase finds the fact and the turn by meaning, and the fact is stored embedded",
    async () => {
      const w = (on ??= await plantFact(manifest.id, true));
      const { host, caller } = w.golden;
      // the embedding job drains: a drain does what the loop tick does; polled to a deadline, never slept
      const found = await pollUntil("the paraphrase finds the fact", async () => {
        await host.drain();
        const result = await host.searchMemory({ caller, text: w.paraphrase, mode: SearchMode.Semantic });
        return result.hits.some((hit) => hit.memory.statement.includes(w.nonce)) ? result : null;
      });
      expect(found.semantic).toBe(true);
      const hit = found.hits.find((one) => one.memory.statement.includes(w.nonce));
      const vectors = await factVectors(w.golden, hit?.memory.id ?? "");
      expect(vectors.length).toBeGreaterThanOrEqual(1);
      expect(vectors.every((vector) => vector.embeddedAt !== null)).toBe(true);
      expect(hit?.memory.embeddingModel).not.toBeNull();
      const history = await pollUntil("the paraphrase finds the turn", async () => {
        await host.drain();
        const result = await host.searchHistory({ caller, mode: SearchMode.Semantic, query: w.paraphrase });
        return result.hits.some((one) => one.sessionId === w.sessionId) ? result : null;
      });
      expect(history.semantic).toBe(true);
      expect(await memoryChangeCount(host, caller, w.sessionId)).toBeGreaterThanOrEqual(1);
      await verify(w.golden, [w.sessionId], manifest);
      await logUsage(w.golden, manifest, "embedder-on", [w.sessionId]);
    },
    GOLDEN_TIMEOUT_MS,
  );

  liveTest(
    "with the embedder off, keyword search still answers and says it is not semantic",
    async () => {
      const w = (off ??= await plantFact(manifest.id, false));
      const { host, caller } = w.golden;
      const memory = await host.searchMemory({ caller, text: w.nonce });
      expect(memory.semantic).toBe(false);
      expect(memory.hits.some((hit) => hit.memory.statement.includes(w.nonce))).toBe(true);
      const history = await host.searchHistory({ caller, query: w.nonce });
      expect(history.mode).toBe(SearchMode.Keyword);
      expect(history.semantic).toBe(false);
      expect(history.hits.some((hit) => hit.sessionId === w.sessionId)).toBe(true);
      await verify(w.golden, [w.sessionId], manifest);
      await logUsage(w.golden, manifest, "embedder-off", [w.sessionId]);
    },
    GOLDEN_TIMEOUT_MS,
  );
});
