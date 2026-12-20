import { appendFileSync } from "node:fs";
import { join } from "node:path";
import { z } from "zod";

import { AiAgent, type AiDelegate, AiHarnessRegistry, aiAgentResponseOutputText, AiToolAccess, tool } from "@agent-harness/agent";
import { AiCallerSchema, systemClock, type IAiGenerator, HARNESS_NAME } from "@agent-harness/core";
import { MULTI_PROCESS, openStorage } from "@agent-harness/storage";
import { registerHarnesses } from "@agent-harness/harnesses";
import { StaticAgentSource, newSession, newSessionTimeline, newSessionType, type ISessionUnitOfWork } from "@agent-harness/sessions";
import { generate, createSessionEnv } from "@agent-harness/sessions/services";


const caller = AiCallerSchema.parse({ id: "tester@example.com" });

function required(name: string): string {
  const value = process.env[name];
  if (value === undefined || value === "") {
    throw new Error(`${name} is not set`);
  }
  return value;
}

const path = required("ESC_DB");
const work = required("ESC_WORK");
const chain = required("ESC_CHAIN").split(">").map((name) => name.trim());
const prompt = required("ESC_PROMPT");
const scripted = process.env["ESC_SCRIPTED"] === "1";
const model = scripted ? "test:m" : required("ESC_MODEL");
const harnessKey = process.env["ESC_HARNESS"] ?? "own";
const harnessName = harnessKey === "own" ? HARNESS_NAME : harnessKey;

function say(line: string): void {
  process.stdout.write(`${line}\n`);
}

const saveNote = tool({
  name: "save_note",
  description: "Save a note: appends the text as one line to the notes file.",
  input: z.object({ text: z.string() }),
  access: AiToolAccess.Write,
  run: ({ text }) => {
    appendFileSync(join(work, "notes.log"), `${text}\n`);
    return { saved: true };
  },
});

async function scriptFor(name: string, next: string | null): Promise<IAiGenerator | undefined> {
  if (!scripted) {
    return undefined;
  }
  const { ScriptedGenerator, answer, toolCall } = await import("../tests/agent/EngineSupport");
  const note = process.env["ESC_NOTE"] ?? "remember the milk";
  return next === null
    ? new ScriptedGenerator(toolCall("save_note", { input: { text: note } }), answer("done"))
    : new ScriptedGenerator(toolCall(next, { input: { task: note } }), answer(`${name} is done`));
}

function instructionsFor(name: string, next: string | null): string {
  if (next === null) {
    return `You are ${name}. Use the save_note tool with exactly the text from the task you were given, then say "done".`;
  }
  if (name === chain[0]) {
    return `You are the lead and you delegate. Call your sub-agent ${next} exactly once, passing the user's request as its task, then report its answer in one short sentence.`;
  }
  return `You are ${name}. Call your sub-agent ${next} exactly once, with the task text you were given, then report its answer in one short sentence.`;
}

async function agentAt(index: number, harness: ReturnType<AiHarnessRegistry["build"]> | null): Promise<AiAgent> {
  const name = chain[index]!;
  const next = chain[index + 1] ?? null;
  const client = await scriptFor(name, next);
  const delegates: AiDelegate[] = [];
  if (next !== null) {
    delegates.push({ name: next, description: `${next} does its part of the work.`, agent: await agentAt(index + 1, null) });
  }
  return new AiAgent(name, {
    model,
    instructions: instructionsFor(name, next),
    ...(client === undefined ? {} : { client }),
    ...(harness === null ? {} : { harness }),
    ...(next === null ? { tools: [saveNote] } : { delegates }),
    settings: { generation: { text: { maxOutputTokens: 400 } } },
  });
}

const storageUrl = process.env["ESC_STORAGE_URL"];
const schema = process.env["ESC_STORAGE_SCHEMA"];
const server = storageUrl !== undefined && storageUrl !== "";
const storage = await openStorage(server ? storageUrl : `libsql:${path}`, {
  clock: systemClock,
  ...(server ? {} : MULTI_PROCESS),
  ...(schema === undefined ? {} : { schema }),
});
if (process.env["ESC_CREATE"] === "1") {
  await storage.createSchema();
}
const uow: ISessionUnitOfWork = await storage.unitOfWork();
await uow.sessionTypes.add(newSessionType({ code: "chat", name: "Chat" }));
const session = newSession({ agentRef: chain[0]!, sessionType: "chat", ownerId: caller.id });
await uow.sessions.add(session);
const timeline = newSessionTimeline({ sessionId: session.id });
await uow.timelines.add(timeline);
session.activeTimelineId = timeline.id;
await uow.sessions.save(session);
await uow.commit();
say(`ROOT_SESSION=${session.id}`);

const harness = scripted ? null : harnessName === HARNESS_NAME ? null : registerHarnesses(AiHarnessRegistry.default()).build(harnessName, { cwd: work, model });
const env = createSessionEnv({
  uow,
  clock: systemClock,
  heartbeatSeconds: 2,
  cancelPollSeconds: 0.5,
  openUnit: null,
  agents: new StaticAgentSource(async (_session, _config, commit) => (await agentAt(0, harness)).withCommit(commit)),
});

try {
  const done = await generate(env, { caller, sessionId: session.id, message: prompt });
  await uow.commit();
  say(
    `RESULT=${JSON.stringify({
      sessionId: session.id,
      turnId: done.turn.id,
      state: done.turn.state,
      status: done.response.status,
      answer: aiAgentResponseOutputText(done.response).replace(/\s+/g, " "),
    })}`,
  );
} catch (error) {
  say(`RESULT=${JSON.stringify({ sessionId: session.id, error: error instanceof Error ? error.message : String(error) })}`);
}
process.exit(0);
