import { expect } from "bun:test";

import { AiRole, aiMessageFromText } from "@agent-harness/core/Messages";
import { SessionTurnState, sessionMessageOf, turnEdgesOf } from "@agent-harness/sessions/records/index";
import { recoverStaleTurns } from "@agent-harness/sessions/services/SessionRecovery";
import { seedTurn } from "../../../db/support";
import { StepRegistry } from "../../Gherkin";
import type { SearchAuditWorld } from "./SearchAuditSteps";

export const edgeSteps = new StepRegistry<SearchAuditWorld>();
const steps = edgeSteps;

// A turn as the journal leaves it when its process dies after the answer was written: both messages stored, the first edge
// written when the turn started, the last never.
async function cutOffTurn(world: SearchAuditWorld, position: number, name: string, state: SessionTurnState, ask: string, answer: string): Promise<void> {
  const seeded = world.seeded(name);
  const turn = await seedTurn(world.uow, seeded.session, seeded.timeline, position, {
    tenant: seeded.session.tenant,
    state,
    startedAt: new Date("2026-03-01T10:00:00Z"),
    lastEventAt: new Date("2026-03-01T10:00:01Z"),
    claimedBy: null,
  });
  seeded.turns.set(position, turn);
  const ids = [`${turn.id}-m0`, `${turn.id}-m1`];
  await world.uow.messages.append(sessionMessageOf(turn.id, 0, aiMessageFromText(AiRole.USER, ask, { id: ids[0] as string })));
  await world.uow.messages.append(sessionMessageOf(turn.id, 1, aiMessageFromText(AiRole.ASSISTANT, answer, { id: ids[1] as string })));
  const [first] = turnEdgesOf(
    { turnId: turn.id, sessionId: seeded.session.id, tenant: seeded.session.tenant },
    { role: AiRole.USER.value, messageId: ids[0] as string },
    { role: AiRole.ASSISTANT.value, messageId: ids[1] as string },
  );
  await world.uow.edges.add(first!);
  await world.uow.commit();
}

steps.step(
  "a turn {int} of {string} is running and silent for long, with its first edge only: it asks {string} and its answer was {string}",
  async (world: SearchAuditWorld, position: number, name: string, ask: string, answer: string) => {
    await cutOffTurn(world, position, name, SessionTurnState.Running, ask, answer);
  },
);

steps.step("the recovery sweep runs", async (world: SearchAuditWorld) => {
  const swept = await recoverStaleTurns(world.env, { idleForSeconds: 60 });
  expect(swept.recovered.length).toBeGreaterThan(0);
});

steps.step("turn {int} of {string} has the edges {string}", async (world: SearchAuditWorld, position: number, name: string, expected: string) => {
  const edges = await world.uow.edges.ofTurn(world.turnOf(name, position).id);
  expect(edges.map((edge) => edge.edge).join(", ")).toBe(expected);
});

steps.step("the hits, in any order, are {string}", (world: SearchAuditWorld, expected: string) => {
  const got = (world.history?.hits ?? []).map((hit) => world.render(hit)).sort();
  expect(got.join(", ")).toBe(expected.split(", ").sort().join(", "));
});
