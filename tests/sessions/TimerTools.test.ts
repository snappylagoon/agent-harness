import { toolData } from "../support/ToolData";
import { describe, expect, test } from "bun:test";

import { AiToolInvocationSchema, aiToolListEverything } from "@agent-harness/agent/tools/Contract";
import type { AiToolOutcome } from "@agent-harness/agent/tools/Contract";
import { AiToolAccess } from "@agent-harness/agent";
import { AiCallerSchema } from "@agent-harness/core/Caller";
import { TIMER_TOOL, timerTools } from "@agent-harness/sessions/TimerTools";
import { fresh, seedSession } from "../db/support";

const ann = AiCallerSchema.parse({ id: "ann" });
const bob = AiCallerSchema.parse({ id: "bob" });
const EVERY = { kind: "every", every_seconds: 600 };

async function world() {
  const made = fresh();
  const chat = (await seedSession(made.uow, { ownerId: ann.id, tenant: "default" })).session;
  await made.uow.commit();
  const [tool] = timerTools({ open: async () => ({ uow: made.uow, release: async () => made.uow.commit() }) });
  const call = (input: Record<string, unknown>, caller = ann, inChat = true): Promise<AiToolOutcome> =>
    tool!.invoke(
      AiToolInvocationSchema.parse({ callId: "c1", tool: TIMER_TOOL, input, enabled: aiToolListEverything(), caller, ...(inChat ? { conversationId: chat.id.replaceAll("-", "") } : {}) }),
    );
  const data = (outcome: AiToolOutcome): any => {
    expect(outcome.kind).toBe("completed");
    return toolData((outcome as { output: string }).output);
  };
  return { call, data, tool: tool as unknown as { spec: { access: string } } };
}

const create = { op: "create", name: "check", schedule: EVERY, template: "Check the build.", tools: ["bash"], access: "write" };

describe("the timer tool", () => {
  test("is a write tool, so the person approves each call", async () => {
    expect((await world()).tool.spec.access).toBe(AiToolAccess.Write);
  });

  test("create, list and cancel on the chat's own timers; create says what was approved", async () => {
    const w = await world();
    const first = await w.call(create);
    const made = w.data(first);
    expect(made.approved).toEqual({ tools: ["bash"], access: "write" });
    expect(made.timer).toMatchObject({ name: "check", state: "active", schedule: EVERY });
    expect(w.data(await w.call({ op: "list" })).timers).toHaveLength(1);
    expect(w.data(await w.call({ op: "cancel", timer_id: made.timer.id })).timer.state).toBe("canceled");
    expect(w.data(await w.call({ op: "list", state: "active" })).timers).toEqual([]);
  });

  test.each([
    ["create without a schedule", { op: "create", name: "x", template: "t" }],
    ["create with a bad cron", { ...create, schedule: { kind: "cron", expression: "nope" } }],
    ["cancel without an id", { op: "cancel" }],
  ])("%s is an input error", async (_name, input) => {
    const w = await world();
    expect((await w.call(input as Record<string, unknown>)).kind).toBe("failed");
  });

  test("a call outside a chat, or by a person who cannot see it, fails", async () => {
    const w = await world();
    expect((await w.call(create, ann, false)).kind).toBe("failed");
    expect((await w.call(create, bob)).kind).toBe("failed");
  });
});
