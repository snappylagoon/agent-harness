import { z } from "zod";

import { AiAgent, AiToolAccess, tool } from "@agent-harness/agent";
import { AiPermissionMode } from "@agent-harness/agent/tools/Permissions";
import { AiCallerSchema, aiMessageText, AiRole, systemClock } from "@agent-harness/core";
import type { AiClient } from "@agent-harness/core";
import type { IAiGenerator } from "@agent-harness/core/Execution";
import { openStorage, MULTI_PROCESS } from "@agent-harness/storage";
import { agentParts, SessionAgentSource } from "@agent-harness/sessions/Runtime";
import { CHAT } from "@agent-harness/sessions/Seed";
import { seedSessionTypes } from "@agent-harness/sessions/services/SessionSeed";
import { createSession } from "@agent-harness/sessions/services/Sessions";
import { updateSessionSettings } from "@agent-harness/sessions/services/SessionSettings";
import { executeTurn, startTurn } from "@agent-harness/sessions/services/SessionTurns";
import { createSessionEnv } from "@agent-harness/sessions/services/Support";
import type { SessionEnv } from "@agent-harness/sessions/services/Support";

import type { Settings } from "./Integration";
import { AGENT_MARKER, REPLY_TOKENS } from "./Meter";

export const caller = AiCallerSchema.parse({ id: "ann" });

export type Record_ = { readonly tokens: number; readonly project?: string; readonly code?: string };

const WORDS = ["harbor", "ledger", "meadow", "copper", "signal", "orchard", "granite", "lantern", "river", "cedar", "quartz", "willow"];

/** A record of about `tokens` tokens (one short word is about one token), with its hidden fact near the start. */
export function recordText(id: number, record: Record_): string {
  const words = Array.from({ length: Math.max(1, Math.round(record.tokens * 0.75)) }, (_, at) => WORDS[(at * 7 + id * 3) % WORDS.length]!);
  const fact = record.code === undefined ? "" : `IMPORTANT: The access code for project ${record.project} is ${record.code}. `;
  return `Record ${id}. ${fact}Notes: ${words.join(" ")}`;
}

export function newFact(project: string, tokens: number): Required<Record_> {
  const letters = Array.from({ length: 2 }, () => String.fromCharCode(65 + Math.floor(Math.random() * 26))).join("");
  return { tokens, project, code: `${letters}-${1000 + Math.floor(Math.random() * 9000)}` };
}

export type World = {
  readonly env: SessionEnv;
  readonly records: Map<number, Record_>;
  readonly toolCalls: { agent: string; id: number }[];
  newSession(): Promise<{ sessionId: string; timelineId: string }>;
  close(): Promise<void>;
};

export type WorldOptions = {
  readonly path: string;
  readonly model: string;
  readonly client: IAiGenerator;
  readonly settings: Settings;
  readonly delegates: boolean;
};

const instructions = (name: string): string =>
  `You are the ${AGENT_MARKER} "${name}". Do exactly what the latest message asks, with as few words as possible. ` +
  "Call exactly one tool in each reply, and wait for its result before the next call. Remember every access code you see. Asked for an access code, answer with the code only, or UNKNOWN.";

export async function openWorld(options: WorldOptions): Promise<World> {
  const storage = await openStorage(`libsql:${options.path}`, { clock: systemClock, ...MULTI_PROCESS });
  await storage.createSchema();
  const uow = await storage.unitOfWork();
  const records = new Map<number, Record_>();
  const toolCalls: World["toolCalls"] = [];
  const readRecord = (agent: string) =>
    tool({
      name: "read_record",
      description: "Read one stored record by its number.",
      input: z.object({ id: z.number().int() }),
      access: AiToolAccess.Read,
      run: ({ id }) => {
        toolCalls.push({ agent, id });
        const record = records.get(id);
        return record === undefined ? `No record ${id}` : recordText(id, record);
      },
    });
  const settings = {
    generation: { text: { maxOutputTokens: REPLY_TOKENS, reasoning: "low" as const } },
    permissions: { mode: AiPermissionMode.Bypass },
    budget: { maxSteps: 30 },
  };
  const parts = (name: string) => ({ model: options.model, instructions: instructions(name), tools: [readRecord(name)], settings });
  const researcher = new AiAgent("researcher", { ...parts("researcher"), client: options.client });
  const assignments = options.delegates ? { assignments: [{ name: "researcher", description: "Reads records and reports access codes.", agent: researcher }] } : {};
  const env = createSessionEnv({
    uow,
    clock: systemClock,
    heartbeatSeconds: 0,
    client: options.client as unknown as AiClient,
    // The product's source: it gives the agent the graph of its session type, which is where compaction lives.
    agents: new SessionAgentSource(() => agentParts({ identity: "lead", client: options.client, agent: { ...parts("lead"), ...assignments } })),
  });
  await seedSessionTypes(env, { caller, definitions: [CHAT] });
  await uow.commit();
  return {
    env,
    records,
    toolCalls,
    newSession: async () => {
      const { session } = await createSession(env, { caller, agentRef: "lead", sessionType: CHAT.code });
      await updateSessionSettings(env, { caller, sessionId: session.id, config: options.settings.config });
      const timelineId = (await uow.sessions.get(session.id))!.activeTimelineId!;
      await uow.commit();
      return { sessionId: session.id, timelineId };
    },
    close: async () => {
      await uow.rollback();
      await storage.close();
    },
  };
}

export type TurnOutcome = { readonly turnId: string; readonly state: string; readonly answer: string; readonly messageId: string | null };

export async function outcomeOf(env: SessionEnv, turnId: string): Promise<TurnOutcome> {
  const turn = (await env.uow.turns.get(turnId))!;
  const said = (await env.uow.messages.ofTurns([turnId])).map((row) => row.message).filter((message) => message.role === AiRole.ASSISTANT && aiMessageText(message).trim() !== "");
  await env.uow.commit();
  const last = said[said.length - 1];
  return { turnId, state: turn.state, answer: last === undefined ? "" : aiMessageText(last), messageId: last?.id ?? null };
}

export async function runTurn(env: SessionEnv, sessionId: string, message: string, watch: (cancel: () => void) => void = () => undefined): Promise<TurnOutcome> {
  const started = await startTurn(env, { caller, sessionId, message });
  await env.uow.commit();
  const run = executeTurn(env, { turnId: started.turn.id, worker: `pid-${process.pid}` });
  watch(() => void run.cancel("canceled by the live test"));
  await run;
  await env.uow.commit();
  return await outcomeOf(env, started.turn.id);
}
