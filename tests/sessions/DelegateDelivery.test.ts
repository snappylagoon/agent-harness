import { describe, expect, test } from "bun:test";

import type { AiDelegate } from "@agent-harness/agent/Delegates";
import { cancelJob, listJobs } from "@agent-harness/sessions/services/SessionJobs";
import { generate } from "@agent-harness/sessions/services/SessionGeneration";
import { ScriptedGenerator, SlowModel, ann, answer, delegateAgent, lookup, subAgentWorld, toolCall, until } from "./SubAgentSupport";

// Every end of a background delegate comes back to the lead's chat through job delivery (docs/JOBS_AND_SUBAGENT_SESSIONS.md): done, failed, out of
// budget and stopped each deliver once, as a turn of the lead on the model the lead ran on (not the host's default), so the lead can retry or tell the person.

const MODEL = "test:lead-model";
type Ending = { readonly name: string; readonly delegate: () => AiDelegate; readonly state: string; readonly stop?: boolean };

const base = { name: "explorer", description: "Looks around.", background: true } as const;
const looping = (): ScriptedGenerator => new ScriptedGenerator(...Array.from({ length: 6 }, (_, index) => toolCall("lookup", { id: `l${index}`, input: { key: "k" } })), answer("never"));

const ENDINGS: readonly Ending[] = [
  { name: "done", state: "succeeded", delegate: () => ({ ...base, agent: delegateAgent("explorer", new ScriptedGenerator(answer("found it"))) }) },
  { name: "failed", state: "failed", delegate: () => ({ ...base, agent: delegateAgent("explorer", new ScriptedGenerator()) }) },
  { name: "out of budget", state: "failed", delegate: () => ({ ...base, maxSteps: 2, agent: delegateAgent("explorer", looping(), { tools: [lookup] }) }) },
  { name: "stopped", state: "canceled", stop: true, delegate: () => ({ ...base, agent: delegateAgent("explorer", new SlowModel(60_000, answer("late"))) }) },
];

describe("a background delegate's end is delivered to the lead's chat", () => {
  test.each(ENDINGS)("$name: the job ends $state and is delivered once, as a turn on the lead's model", async (ending) => {
    const lead = [toolCall("explorer", { id: "t1", input: { task: "look" } }), answer("started"), answer("noted")];
    const world = await subAgentWorld(lead, () => [ending.delegate()]);
    await generate(world.env, { caller: ann, sessionId: world.session.id, message: "go", settings: { generation: { text: { kind: "text", model: MODEL } } } });
    await world.uow.commit();
    const jobs = async () => await listJobs(world.env, { caller: ann, sessionId: world.session.id });
    if (ending.stop === true) {
      await until(async () => (await jobs()).length === 1, 10_000);
      await cancelJob(world.env, { caller: ann, jobId: (await jobs())[0]!.id });
    }
    await until(async () => (await jobs())[0]?.state === ending.state, 30_000);
    const delivered = async () => {
      const rows = await world.uow.jobs.listBySession(world.session.id, {});
      await world.uow.commit();
      return rows[0]?.delivery ?? null;
    };
    await until(async () => (await delivered()) !== null, 30_000);
    expect(await delivered()).not.toBe("none");
    const turnsNow = async () => {
      const session = await world.uow.sessions.get(world.session.id);
      const found = await world.uow.turns.onTimeline(session!.activeTimelineId as string);
      await world.uow.commit();
      return found;
    };
    // the delivery's own turn exists and asks for the lead's model (the host's default is what it would run on otherwise)
    await until(async () => (await turnsNow()).length >= 2, 30_000);
    expect(JSON.stringify((await turnsNow())[1]!.request)).toContain(MODEL);
  }, 60_000);
});
