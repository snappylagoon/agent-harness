import { describe, expect, test } from "bun:test";

import { AGENT_SESSION, AGENT_STOP, ASK_PARENT, SEND_MESSAGE } from "@agent-harness/core";
import { AiToolInvocationSchema, aiToolListEverything } from "@agent-harness/agent/tools/Contract";
import type { AiToolOutcome } from "@agent-harness/agent/tools/Contract";
import { AiCallerSchema } from "@agent-harness/core/Caller";
import { delegateTalkTools } from "@agent-harness/sessions/DelegateTalkTools";
import type { LookupUnit } from "@agent-harness/sessions/MemoryLookup";
import { ConnectionTransactions } from "@agent-harness/storage/orm/mikro/Unit";
import { fresh, seedSession } from "../db/support";

const ann = AiCallerSchema.parse({ id: "ann" });
const LEASE_TIMEOUT_MS = 300;

/** A storage with one shared connection lease: a unit holds it from open until release. */
async function world(open?: (label?: string) => Promise<LookupUnit>) {
  const made = fresh();
  const lead = await seedSession(made.uow, { ownerId: ann.id, tenant: "default", agentRef: "orchestrator" });
  const child = await seedSession(made.uow, { ownerId: ann.id, tenant: "default", agentRef: "builder", parentSessionId: lead.session.id });
  await made.uow.commit();
  const lease = new ConnectionTransactions({ timeoutMs: LEASE_TIMEOUT_MS });
  const labels: (string | undefined)[] = [];
  const leased = async (label?: string): Promise<LookupUnit> => {
    labels.push(label);
    const release = await lease.acquire(undefined, label);
    let done = false;
    return { uow: made.uow, release: async () => void (done || ((done = true), release())) };
  };
  const runtimes = delegateTalkTools({ open: open ?? leased });
  const call = async (tool: string, input: Record<string, unknown>): Promise<AiToolOutcome> => {
    const runtime = runtimes.find((one) => (one as unknown as { spec: { tool: { name: string } } }).spec.tool.name === tool);
    return await runtime!.invoke(
      AiToolInvocationSchema.parse({ callId: "c1", tool, input, enabled: aiToolListEverything(), caller: ann, conversationId: lead.session.id.replaceAll("-", "") }),
    );
  };
  return { child, labels, call };
}

describe("delegate talk storage units", () => {
  test("an open that fails becomes a tool failure, not a throw", async () => {
    const w = await world(async () => {
      throw new Error("lease_timeout: nobody gave the lease");
    });
    const outcome = await w.call(AGENT_SESSION, { target: w.child.session.id });
    expect(outcome.kind).not.toBe("completed");
    expect(outcome).toMatchObject({ kind: "failed", error: { code: "agent_session_failed" } });
  });

  test.each([
    [SEND_MESSAGE, { to: "x", text: "hi" }],
    [AGENT_SESSION, { target: "x" }],
    [ASK_PARENT, { text: "q" }],
    [AGENT_STOP, { to: "x" }],
  ])("%s opens its unit with a label", async (tool, input) => {
    const w = await world();
    await w.call(tool, input);
    expect(w.labels).toEqual([`delegate_talk.${tool}`]);
  });
});
