import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { AiAgent } from "@agent-harness/agent/Agent";
import type { IAiGenerator } from "@agent-harness/core/Execution";
import { AiCallerSchema } from "@agent-harness/core/Caller";
import type { AiCaller } from "@agent-harness/core/Caller";
import { ManualClock } from "@agent-harness/core/Clock";
import { StaticAgentSource } from "@agent-harness/sessions/Agents";
import type { IAgentSource } from "@agent-harness/sessions/Agents";
import { type SessionEnv, createSessionEnv } from "@agent-harness/sessions/services/Support";
import type { AiAgentOptions } from "@agent-harness/agent/Agent";
import { fileUnit, fresh, seedSession } from "../db/support";

export { START, seedSession, seedTurn, userMessage } from "../db/support";

export const ann: AiCaller = AiCallerSchema.parse({ id: "ann" });
export const bob: AiCaller = AiCallerSchema.parse({ id: "bob" });

export function sourceOf(generator: IAiGenerator, extra: Partial<AiAgentOptions> = {}): IAgentSource {
  return new StaticAgentSource(
    (_session, _config, commit) => new AiAgent("agent", { model: "test:m", client: generator, commit, ...extra }),
  );
}

export async function freshEnv(
  generator: IAiGenerator,
  extra: Partial<AiAgentOptions> = {},
  onTurnPending: ((env: SessionEnv, turnId: string) => void) | null = null,
): Promise<ReturnType<typeof fresh> & { readonly env: SessionEnv } & Awaited<ReturnType<typeof seedSession>>> {
  const made = fresh();
  const seeded = await seedSession(made.uow, { ownerId: "ann" });
  await made.uow.commit();
  const env: SessionEnv = createSessionEnv({
    uow: made.uow,
    clock: made.clock,
    agents: sourceOf(generator, { clock: made.clock, ...extra }),
    heartbeatSeconds: 0,
    onTurnPending: onTurnPending === null ? null : (turnId) => onTurnPending(env, turnId),
  });
  return { ...made, ...seeded, env };
}

export async function twoProcesses(
  generator: IAiGenerator,
  extra: Partial<AiAgentOptions> = {},
  options: { readonly poll?: number } = {},
): Promise<{
  readonly running: SessionEnv;
  readonly other: SessionEnv;
  readonly session: Awaited<ReturnType<typeof seedSession>>["session"];
  readonly timeline: Awaited<ReturnType<typeof seedSession>>["timeline"];
}> {
  const path = join(mkdtempSync(join(tmpdir(), "svc-c-")), "units.sqlite");
  const first = fileUnit(path, true);
  const seeded = await seedSession(first, { ownerId: "ann" });
  await first.commit();
  const second = fileUnit(path, false);
  const poll = options.poll ?? 0.01;
  const running = createSessionEnv({
    uow: first,
    clock: new ManualClock(new Date()),
    agents: sourceOf(generator, extra),
    heartbeatSeconds: 0.02,
    cancelPollSeconds: poll,
    openUnit: () => fileUnit(path, false),
  });
  const other = createSessionEnv({ uow: second, clock: new ManualClock(new Date()), agents: sourceOf(generator, extra) });
  return { running, other, ...seeded };
}

export async function until(check: () => Promise<boolean>, timeoutMs = 30_000): Promise<void> {
  const stop = Date.now() + timeoutMs;
  while (Date.now() < stop) {
    if (await check()) {
      return;
    }
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  throw new Error("timed out waiting");
}

export async function currentState(env: SessionEnv, sessionId: string): Promise<string | null> {
  const turn = await env.uow.turns.current(sessionId);
  await env.uow.commit();
  return turn === null ? null : turn.state;
}
