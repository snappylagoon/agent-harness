import type { MemoryBoundary } from "@agent-harness/sessions/MemoryBoundary";
import { MemoryEmbeddingSchema } from "@agent-harness/sessions/MemoryQuery";
import { type SessionEnv, createSessionEnv } from "@agent-harness/sessions/services/Support";
import type { ManualClock } from "@agent-harness/core/Clock";
import { newSessionMemory, newSessionVector } from "@agent-harness/sessions/records/index";
import type { Session, SessionMemory } from "@agent-harness/sessions/records/index";
import type { ISessionUnitOfWork } from "@agent-harness/sessions/repositories/UnitOfWork";
import { fresh, seedSession, seedTurn } from "../db/support";

export async function factWorld(made: { readonly clock: ManualClock; readonly uow: ISessionUnitOfWork } = fresh(), init: Partial<Session> = {}) {
  const { session, timeline } = await seedSession(made.uow, { ownerId: "ann", tenant: "acme", ...init });
  const turn = await seedTurn(made.uow, session, timeline, 1);
  await made.uow.commit();
  const fact = async (statement: string, init: Partial<SessionMemory> = {}): Promise<SessionMemory> => {
    const memory = newSessionMemory({
      sessionId: session.id,
      timelineId: timeline.id,
      sourceTurnId: turn.id,
      kind: "fact",
      statement,
      tenant: session.tenant,
      agentRef: session.agentRef,
      sessionType: session.sessionType,
      ownerId: session.ownerId,
      ...init,
    });
    await made.uow.memories.add(memory);
    await made.uow.commit();
    return memory;
  };
  return { ...made, session, timeline, turn, fact };
}

export const boundaryOf = (session: { tenant: string; agentRef: string; sessionType: string }): MemoryBoundary => ({
  tenant: session.tenant,
  agentRef: session.agentRef,
  visibility: "tenant",
  sessionTypes: [session.sessionType],
  ownerId: null,
  teamRef: null,
});

export async function embedded(world: Awaited<ReturnType<typeof factWorld>>, statement: string, vector: number[], at: Date): Promise<SessionMemory> {
  const memory = await world.fact(statement, { clusterId: `cluster-${statement}` });
  await world.uow.vectors.write(
    newSessionVector({ ownerKind: "memory_fact", ownerId: memory.id, tenant: memory.tenant, sessionId: memory.sessionId, model: "m", vector, embeddedAt: at }),
  );
  await world.uow.commit();
  return memory;
}

const CAPABILITIES = { input: { purposes: false, inputsPerCall: 16, maxTokens: 512, limits: {} }, output: { dimensions: new Set<number>() } };

export function fakeModel(down: "capabilities" | "calls" | null = null, hold: Promise<void> | null = null) {
  const model = {
    calls: 0,
    usage: null as Record<string, unknown> | null,
    async resolve(): Promise<unknown> {
      return { code: "unknown_model" };
    },
    async capabilities(): Promise<unknown> {
      if (down === "capabilities") {
        throw new Error("the registry hiccuped");
      }
      return CAPABILITIES;
    },
    async embed(_address: string, inputs: readonly unknown[]): Promise<unknown> {
      model.calls += 1;
      await hold;
      if (down === "calls") {
        throw new Error("the model is down");
      }
      return { message: { content: inputs.map(() => ({ kind: "embedding", vector: [1, 0] })) }, usage: model.usage };
    },
  };
  return model;
}

export function embedderEnv(
  world: { readonly uow: ISessionUnitOfWork; readonly clock: ManualClock },
  client: ReturnType<typeof fakeModel>,
): SessionEnv {
  return createSessionEnv({ uow: world.uow, clock: world.clock, agents: null, heartbeatSeconds: 0, client: client as never });
}

export const EMBEDDING = MemoryEmbeddingSchema.parse({ model: "fake:m", maxAttempts: 3 });
