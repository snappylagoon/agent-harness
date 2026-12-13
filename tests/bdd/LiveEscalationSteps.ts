import { expect } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

import { AiCallerSchema } from "@agent-harness/core/Caller";
import { systemClock } from "@agent-harness/core/Clock";
import { MULTI_PROCESS, openStorage } from "@agent-harness/storage/Storage";
import type { Session } from "@agent-harness/sessions/records/index";
import { type PendingApproval, answerApproval, listPendingApprovals } from "@agent-harness/sessions/services/SessionApprovals";
import { type SessionEnv, createSessionEnv } from "@agent-harness/sessions/services/Support";
import { Host, type HostResult } from "./EscalationHost";
import { steps } from "./Steps";
import { World } from "./World";

// ── the live escalation: the turn runs in ONE OS process (examples/LiveEscalation.ts) and a person answers from ANOTHER ──────
//
// This process is the person. It spawns the host in the background, opens its own connection to the same SQLite file (both
// with the MULTI_PROCESS preset, docs/SQLITE.md) and reads and answers the stored asks at the root session. Assertions read
// the store and the note file, never the model's prose.

const PERSON = AiCallerSchema.parse({ id: "tester@example.com" });
const POLL_MS = 500;
const PATIENCE_MS = 180_000;

/** One scenario's live escalation: the host, the person's own connection, and what was learned. */
class LiveEscalation {
  chain = "lead>scribe";

  host: Host | null = null;

  rootId = "";

  result: HostResult | null = null;

  env: SessionEnv | null = null;

  close: (() => Promise<void>) | null = null;

  /** The ask the person found at the root, once it did. */
  ask: PendingApproval | null = null;
}

const STATE = new WeakMap<World, LiveEscalation>();

function stateOf(world: World): LiveEscalation {
  let found = STATE.get(world);
  if (found === undefined) {
    found = new LiveEscalation();
    STATE.set(world, found);
    // the host goes first, then the person's connection: a database file that is still open cannot be removed
    world.asyncCleanups.push(async () => {
      found!.host?.kill();
      await found!.close?.();
    });
  }
  return found;
}

function hostOf(live: LiveEscalation): Host {
  if (live.host === null) {
    throw new Error("the host process was not started: add 'When the host process ... in the background'");
  }
  return live.host;
}

function envOf(live: LiveEscalation): SessionEnv {
  if (live.env === null) {
    throw new Error("the person has no connection yet");
  }
  return live.env;
}

function wait(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/** What the person sees at `sessionId`, with the read transaction ended so no lock is held between polls. */
async function pendingAt(live: LiveEscalation, sessionId: string): Promise<readonly PendingApproval[]> {
  const env = envOf(live);
  try {
    return await listPendingApprovals(env, { caller: PERSON, sessionId });
  } finally {
    await env.uow.commit();
  }
}

/** The session an agent ran in: the tree under the root is searched. */
async function sessionOf(live: LiveEscalation, name: string): Promise<Session> {
  const env = envOf(live);
  const queue: string[] = [live.rootId];
  while (queue.length > 0) {
    const kids = await env.uow.sessions.childrenOf(queue.shift()!);
    await env.uow.commit();
    for (const kid of kids) {
      if (kid.agentRef === name) {
        return kid;
      }
      queue.push(kid.id);
    }
  }
  throw new Error(`no session of the agent '${name}'\n${hostOf(live).diagnostics()}`);
}

async function turnStates(live: LiveEscalation, session: Session): Promise<string[]> {
  const env = envOf(live);
  const turns = await env.uow.turns.onTimeline(session.activeTimelineId as string);
  await env.uow.commit();
  return turns.map((turn) => turn.state);
}

function notes(world: World): string[] {
  const file = join(world.work, "notes.log");
  return existsSync(file) ? readFileSync(file, "utf8").split("\n").filter((line) => line !== "") : [];
}

// ── the host process, in the background ──────────────────────────────────────────────────────────────────────────────────

steps.step("a chain of agents {string}", (world: World, chain: string) => {
  stateOf(world).chain = chain;
});

/**
 * `STORAGE_URL` puts both processes on that server storage, in a schema of this scenario's
 * own, instead of on a SQLite file: the same two processes on PostgreSQL (`bun examples/WithPostgres.ts bun test`).
 */
const STORAGE_URL = process.env["STORAGE_URL"] ?? "";
let schemas = 0;

steps.step("the host process starts the lead in the background asking {string}", async (world: World, prompt: string) => {
  const live = stateOf(world);
  const schema = `esc_${process.pid}_${Date.now().toString(36)}_${(schemas += 1)}`;
  live.host = new Host({
    ESC_DB: join(world.work, "escalation.sqlite"),
    ...(STORAGE_URL === "" ? {} : { ESC_STORAGE_URL: STORAGE_URL, ESC_STORAGE_SCHEMA: schema }),
    ESC_CREATE: "1",
    ESC_HARNESS: world.harnessKey,
    ESC_MODEL: world.model,
    ESC_WORK: world.work,
    ESC_CHAIN: live.chain,
    ESC_PROMPT: prompt,
    // the deterministic version: the same two processes and the same file, with the scripted models of tests/agent/EngineSupport
    ...(world.providerKey === "scripted" ? { ESC_SCRIPTED: "1" } : {}),
  });
  live.rootId = await live.host.root.promise;
  // the person's own connection, to the same file: the host has created the schema and committed the session by now
  if (STORAGE_URL !== "") {
    const storage = await openStorage(STORAGE_URL, { clock: systemClock, schema });
    live.env = createSessionEnv({ uow: await storage.unitOfWork(), clock: systemClock, heartbeatSeconds: 0 });
    live.close = async () => await storage.close();
    return;
  }
  const storage = await openStorage(`libsql:${join(world.work, "escalation.sqlite").replaceAll("\\", "/")}`, { clock: systemClock, ...MULTI_PROCESS });
  live.env = createSessionEnv({ uow: await storage.unitOfWork(), clock: systemClock, heartbeatSeconds: 0 });
  live.close = async () => await storage.close();
});

// ── the person, in this process ──────────────────────────────────────────────────────────────────────────────────────────

steps.step("the person finds an approval for {string} waiting at the root session", async (world: World, tool: string) => {
  const live = stateOf(world);
  const host = hostOf(live);
  const until = Date.now() + PATIENCE_MS;
  let seen: readonly PendingApproval[] = [];
  while (Date.now() < until) {
    seen = await pendingAt(live, live.rootId);
    if (seen.length > 0) {
      break;
    }
    if (!host.alive) {
      throw new Error(`the host process ended before any approval waited at the root\n${host.diagnostics()}`);
    }
    await wait(POLL_MS);
  }
  expect(seen.length, `no approval waited at the root after ${PATIENCE_MS / 1000}s\n${host.diagnostics()}`).toBeGreaterThan(0);
  expect(seen).toHaveLength(1);
  live.ask = seen[0]!;
  expect(live.ask.tool).toBe(tool);
  expect(live.ask.rootSessionId).toBe(live.rootId);
});

function askOf(live: LiveEscalation): PendingApproval {
  if (live.ask === null) {
    throw new Error("no approval was found: add 'the person finds an approval for ...'");
  }
  return live.ask;
}

steps.step("that approval was raised by the session of the agent {string}", async (world: World, name: string) => {
  const live = stateOf(world);
  expect(askOf(live).raisedSessionId).toBe((await sessionOf(live, name)).id);
});

steps.step("that approval carries the note {string}", (world: World, text: string) => {
  expect(askOf(stateOf(world)).input).toMatchObject({ text });
});

steps.step("that approval's path runs through the sessions of the agents {string}", async (world: World, names: string) => {
  const live = stateOf(world);
  const ids: string[] = [live.rootId];
  for (const name of names.split(",").map((one) => one.trim())) {
    ids.push((await sessionOf(live, name)).id);
  }
  expect(askOf(live).path).toEqual(ids);
});

steps.step("the person sees the same approval from the session of the agent {string}", async (world: World, name: string) => {
  const live = stateOf(world);
  const seen = await pendingAt(live, (await sessionOf(live, name)).id);
  expect(seen.map((one) => one.id)).toEqual([askOf(live).id]);
});

steps.step("the person approves it at the root session from their own connection", async (world: World) => {
  const live = stateOf(world);
  const env = envOf(live);
  try {
    await answerApproval(env, { caller: PERSON, sessionId: live.rootId, askId: askOf(live).askId, approved: true, reason: "yes" });
  } finally {
    await env.uow.commit();
  }
});

steps.step("the person refuses it at the root session from their own connection", async (world: World) => {
  const live = stateOf(world);
  const env = envOf(live);
  try {
    await answerApproval(env, { caller: PERSON, sessionId: live.rootId, askId: askOf(live).askId, approved: false, reason: "not that" });
  } finally {
    await env.uow.commit();
  }
});

// ── the end of the run, and what it left in the store and in the file ───────────────────────────────────────────────────

steps.step("the host process ends having printed its result", async (world: World) => {
  const live = stateOf(world);
  const host = hostOf(live);
  const timeout = wait(PATIENCE_MS).then(() => {
    throw new Error(`the host process did not finish in ${PATIENCE_MS / 1000}s\n${host.diagnostics()}`);
  });
  live.result = await Promise.race([host.result.promise, timeout]);
  const code = await Promise.race([host.exited, timeout]);
  expect(code, host.diagnostics()).toBe(0);
  expect(live.result.error, host.diagnostics()).toBeUndefined();
});

steps.step("the lead's turn ended as {string} in the host process", (world: World, state: string) => {
  const live = stateOf(world);
  expect<string | undefined>(live.result?.state, hostOf(live).diagnostics()).toBe(state);
});

steps.step("the notes file has the line {string} exactly once", (world: World, text: string) => {
  expect(notes(world).filter((line) => line === text), hostOf(stateOf(world)).diagnostics()).toHaveLength(1);
});

steps.step("the notes file has no lines", (world: World) => {
  expect(notes(world)).toEqual([]);
});

steps.step("the session of the agent {string} ended its only turn as {string}", async (world: World, name: string, state: string) => {
  const live = stateOf(world);
  expect(await turnStates(live, await sessionOf(live, name)), hostOf(live).diagnostics()).toEqual([state]);
});

steps.step("the stored approval was answered by the person as {string}", async (world: World, state: string) => {
  const live = stateOf(world);
  const env = envOf(live);
  const stored = await env.uow.approvalAsks.ofRoot(live.rootId);
  await env.uow.commit();
  expect(stored).toHaveLength(1);
  expect(stored[0]).toMatchObject({ state, answeredBy: PERSON.id });
});
