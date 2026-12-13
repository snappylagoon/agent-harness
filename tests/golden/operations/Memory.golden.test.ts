import { goldenLabel } from "../support/Titles";
import { afterAll, expect } from "bun:test";
import { randomBytes } from "node:crypto";

import { AiAgentEventKind } from "@agent-harness/agent/events/Kinds";
import { AiMemoryRecalledExtension } from "@agent-harness/agent/records/Recall";
import { aiMessageExtensions } from "@agent-harness/core/Messages";
import { OPERATIONS } from "@agent-harness/core/operations/Names";
import { MEMORY_VISIBILITY } from "@agent-harness/core/operations/Options";
import { OperationRunStatus } from "@agent-harness/core/operations/Run";
import { AiTurnOutcome } from "@agent-harness/agent/records/Outcome";
import { SessionTurnState } from "@agent-harness/sessions/records/Turn";

import { defineManifest } from "../support/Manifest";
import { openRecallHost } from "./AgentHost";
import { aspect } from "../support/Settings";
import { GOLDEN_TIMEOUT_MS, ask, configureSessionType, liveDescribe, liveTest, logUsage, memoryChangeCount, pollUntil, settleRuns, verify } from "./Support";
import type { GoldenHost } from "./Support";

// G03a and G03b (plan section 2): memory.extract writes a planted fact, memory.recall brings it to a second session of the same owner.
// The parrot name is made per run (a "secret codeword" is not kept as a fact by the extractor). Structure only: run status, stored facts, the recall record of the turn; never the answer's wording.
const EXTRACT = OPERATIONS["memory.extract"].id;
const RECALL = OPERATIONS["memory.recall"].id;

const turnEnded = { kind: AiAgentEventKind.TurnEnded, min: 1, where: { field: "state", value: AiTurnOutcome.Completed } } as const;

export const manifest = defineManifest({
  id: "G03a",
  tier: "live",
  cost: "cents",
  events: [turnEnded],
  runs: [{ operation: EXTRACT, status: OperationRunStatus.Ok, min: 1 }],
});

export const manifestRecall = defineManifest({
  id: "G03b",
  tier: "live",
  cost: "cents",
  events: [turnEnded],
  runs: [{ operation: RECALL, status: OperationRunStatus.Ok, min: 1 }],
});

export const manifests = [manifest, manifestRecall] as const;

type World = { readonly golden: GoldenHost; readonly nonce: string; sessionA: string };
let world: World | null = null;

afterAll(async () => {
  await world?.golden.dispose();
});

/** The host (with the Titan embedder) and the nonce, made by the first test that needs them: nothing is opened while LIVE is unset. */
async function open(): Promise<World> {
  if (world === null) {
    const golden = await openRecallHost(manifest.id);
    // the facts are the owner's, so a second session of the same owner can find them
    const memory = { ...aspect.memory(), options: { visibility: MEMORY_VISIBILITY.Owner } };
    await configureSessionType(golden, { memory });
    world = { golden, nonce: `zq${randomBytes(4).toString("hex")}`, sessionA: "" };
  }
  return world;
}

liveDescribe(`${goldenLabel("G03a")}; ${goldenLabel("G03b")}`, () => {
  liveTest(
    "G03a the planted codeword is written as a fact, and memory.changed is announced",
    async () => {
      const w = await open();
      const { session } = await w.golden.host.createSession({ caller: w.golden.caller });
      w.sessionA = session.id;
      const turn = await ask(w.golden, session.id, `Please remember this about me for later: my pet parrot is named ${w.nonce}. Just say OK.`);
      expect(turn.state).toBe(SessionTurnState.FinalAnswer);
      const [run] = await settleRuns(w.golden, session.id, EXTRACT);
      expect(run?.status).toBe(OperationRunStatus.Ok);
      const { host, caller } = w.golden;
      const facts = await pollUntil("the extracted fact is listed", async () => {
        const { items } = await host.listMemory({ caller, sessionId: session.id });
        return items.some((fact) => fact.statement.includes(w.nonce)) ? items : null;
      });
      expect(facts.length).toBeGreaterThanOrEqual(1);
      expect(await memoryChangeCount(host, caller, session.id)).toBeGreaterThanOrEqual(1);
      await verify(w.golden, [session.id], manifest);
      await logUsage(w.golden, manifest, "extract", [session.id]);
    },
    GOLDEN_TIMEOUT_MS,
  );

  liveTest(
    "G03b the fact of session A is in the facts injected into session B of the same owner",
    async () => {
      const w = await open();
      expect(w.sessionA).not.toBe("");
      const { host, caller } = w.golden;
      // the embedder has to have seen the fact before a search can find it: a drain does what the loop's tick does
      await pollUntil("the fact is embedded", async () => {
        await host.drain();
        const status = await host.searchMemory({ caller, text: w.nonce });
        return status.hits.length > 0 ? status : null;
      });
      const { session } = await host.createSession({ caller });
      const turn = await ask(w.golden, session.id, "What is my pet parrot's name?");
      expect(turn.state).toBe(SessionTurnState.FinalAnswer);
      const [run] = await settleRuns(w.golden, session.id, RECALL);
      expect(run?.status).toBe(OperationRunStatus.Ok);
      const { items } = await host.getTranscript({ caller, sessionId: session.id });
      const injected = items
        .flatMap((item) => item.messages)
        .flatMap((stored) => aiMessageExtensions(stored.message, AiMemoryRecalledExtension))
        .flatMap((record) => record.facts);
      expect(injected.some((fact) => fact.statement.includes(w.nonce))).toBe(true);
      await verify(w.golden, [session.id], manifestRecall);
      await logUsage(w.golden, manifestRecall, "recall", [session.id]);
    },
    GOLDEN_TIMEOUT_MS,
  );
});
