import { randomBytes } from "node:crypto";

import { OPERATIONS } from "@agent-harness/core/operations/Names";
import { MEMORY_VISIBILITY } from "@agent-harness/core/operations/Options";
import { OperationRunStatus } from "@agent-harness/core/operations/Run";
import { VectorOwnerKind } from "@agent-harness/sessions/records/Embedding";
import { SessionTurnState } from "@agent-harness/sessions/records/Turn";

import { ask, configureSessionType, openGoldenHost, pollUntil, settleRuns } from "../operations/Support";
import type { GoldenHost } from "../operations/Support";
import { aspect } from "../support/Settings";

const EXTRACT = OPERATIONS["memory.extract"].id;

export function plantedFact(nonce: string): { readonly statement: string; readonly paraphrase: string } {
  return {
    statement: `Please remember this for later: our team mascot is a purple axolotl named ${nonce}. Just say OK.`,
    paraphrase: "Which violet amphibian stands for our group?",
  };
}

export function newNonce(): string {
  return `zq${randomBytes(4).toString("hex")}`;
}

export type PlantedWorld = { readonly golden: GoldenHost; readonly sessionId: string; readonly nonce: string; readonly paraphrase: string };

export async function plantFact(id: string, embedder: boolean): Promise<PlantedWorld> {
  const golden = await openGoldenHost({ id, embedder });
  try {
    const memory = { ...aspect.memory(), options: { visibility: MEMORY_VISIBILITY.Owner } };
    await configureSessionType(golden, { memory });
    const { session } = await golden.host.createSession({ caller: golden.caller });
    const nonce = newNonce();
    const fact = plantedFact(nonce);
    const turn = await ask(golden, session.id, fact.statement);
    if (turn.state !== SessionTurnState.FinalAnswer) {
      throw new Error(`the planting turn ended ${turn.state}`);
    }
    const [run] = await settleRuns(golden, session.id, EXTRACT);
    if (run?.status !== OperationRunStatus.Ok) {
      throw new Error(`memory.extract ended ${String(run?.status)}`);
    }
    await pollUntil("the extracted fact is listed", async () => {
      const { items } = await golden.host.listMemory({ caller: golden.caller, sessionId: session.id });
      return items.some((item) => item.statement.includes(nonce)) ? items : null;
    });
    return { golden, sessionId: session.id, nonce, paraphrase: fact.paraphrase };
  } catch (error) {
    await golden.dispose();
    throw error;
  }
}

export async function factVectors(golden: GoldenHost, factId: string): Promise<readonly { readonly embeddedAt: Date | null; readonly model: string }[]> {
  return await golden.host.withEnv(async (env) => await env.uow.vectors.ofOwner(VectorOwnerKind.MemoryFact, factId));
}
