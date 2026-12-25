import { expect, test } from "bun:test";

import { AGENT_SESSION, ISSUE_WRITE, IssueWriteOp } from "@agent-harness/core";
import { AiToolInvocationSchema, aiToolListEverything } from "@agent-harness/agent/tools/Contract";
import type { AiToolOutcome, IAiToolRuntime } from "@agent-harness/agent/tools/Contract";
import { AiCallerSchema } from "@agent-harness/core/Caller";
import { delegateTalkTools } from "@agent-harness/sessions/DelegateTalkTools";
import { issueTools } from "@agent-harness/sessions/IssueTools";
import type { LookupUnit } from "@agent-harness/sessions/MemoryLookup";
import { SessionTurnState, newProject, newSessionJob, newSessionProject, sessionMessageOf } from "@agent-harness/sessions/records/index";
import { newTurnRequest, turnRequestStored } from "@agent-harness/sessions/services/TurnRunner";
import { ConnectionTransactions } from "@agent-harness/storage/orm/mikro/Unit";
import { START, fresh, seedSession, seedTurn, userMessage } from "../db/support";

const ann = AiCallerSchema.parse({ id: "ann" });
const LEASE_TIMEOUT_MS = 300;

/** One shared strict lease; a working child session of a lead chat that is bound to a project (so it can file issues). */
async function world() {
  const made = fresh();
  const project = newProject({ tenant: "default", name: "P", slug: "p", rootPath: "/p", ownerId: ann.id });
  await made.uow.projects.create(project);
  const lead = await seedSession(made.uow, { ownerId: ann.id, tenant: "default", agentRef: "orchestrator" });
  const child = await seedSession(made.uow, { ownerId: ann.id, tenant: "default", agentRef: "builder", parentSessionId: lead.session.id });
  await made.uow.sessionProjects.bind(newSessionProject({ sessionId: lead.session.id, projectId: project.id }));
  const turn = await seedTurn(made.uow, lead.session, lead.timeline, 1, {
    request: turnRequestStored(newTurnRequest({ caller: ann, message: "work" })),
    state: SessionTurnState.FinalAnswer,
    startedAt: START,
    endedAt: START,
    lastEventAt: START,
  });
  await made.uow.messages.append(sessionMessageOf(turn.id, 0, userMessage("u-lead", "work")));
  await made.uow.jobs.add(newSessionJob({ sessionId: lead.session.id, turnId: turn.id, callId: "call-1", tool: "builder", startedAt: START, callerId: ann.id, childSessionId: child.session.id }));
  await made.uow.commit();
  const lease = new ConnectionTransactions({ timeoutMs: LEASE_TIMEOUT_MS, strict: true });
  const leased = async (label?: string): Promise<LookupUnit> => {
    const release = await lease.acquire(undefined, label);
    let done = false;
    return { uow: made.uow, release: async () => void (done || ((done = true), release())) };
  };
  const runtimes: IAiToolRuntime[] = [...delegateTalkTools({ open: leased, pollMilliseconds: 5 }), ...issueTools({ open: leased, tenant: "default" })];
  const call = async (tool: string, input: Record<string, unknown>, signal?: AbortSignal): Promise<AiToolOutcome> => {
    for (const runtime of runtimes) {
      if ((await runtime.tools(aiToolListEverything())).some((spec) => spec.tool.name === tool)) {
        return await runtime.invoke(
          AiToolInvocationSchema.parse({ callId: "c1", tool, input, enabled: aiToolListEverything(), caller: ann, conversationId: lead.session.id.replaceAll("-", ""), signal }),
        );
      }
    }
    throw new Error(`no tool ${tool}`);
  };
  return { child, call };
}

test("an agent_session wait and a parallel issue_write both get the lease", async () => {
  const w = await world();
  const stop = new AbortController();
  const waiting = w.call(AGENT_SESSION, { target: w.child.session.id, wait: 60 }, stop.signal);
  await new Promise((resolve) => setTimeout(resolve, 60));
  const started = performance.now();
  const written = await w.call(ISSUE_WRITE, { op: IssueWriteOp.Create, title: "Parallel" });
  const tookMs = performance.now() - started;
  stop.abort();
  const waited = await waiting;
  expect(written.kind).toBe("completed");
  expect(tookMs).toBeLessThan(LEASE_TIMEOUT_MS / 2);
  expect(JSON.stringify(written)).not.toContain("lease_timeout");
  expect(JSON.stringify(waited)).not.toContain("lease_timeout");
});
