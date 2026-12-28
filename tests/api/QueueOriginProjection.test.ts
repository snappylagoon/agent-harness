import { describe, expect, test } from "bun:test";

import { AiRole, aiMessageFromText } from "@agent-harness/core/Messages";
import { METHODS, toWire } from "@agent-harness/protocol";
import {
  SessionRequestDisposition,
  SessionRequestKind,
  TRUSTED_ORIGIN,
  assignmentQuestionOrigin,
  jobRequestOrigin,
  newSessionRequest,
  originOption,
} from "@agent-harness/sessions";
import { AiJobState } from "@agent-harness/agent/tools/Jobs";
import { queueItemView } from "../../apps/agent-harness-api/src/Adapters";

const message = (text: string) => JSON.parse(JSON.stringify(aiMessageFromText(AiRole.USER, text, { id: "m-1" }))) as never;

function requestWith(options: Record<string, unknown>, kind: SessionRequestKind = SessionRequestKind.Steer) {
  const request = newSessionRequest({
    sessionId: "ses-1",
    seq: 1,
    content: message("payload"),
    authorId: "ann",
    authorKind: "user",
    kind,
    disposition: kind === SessionRequestKind.Steer ? SessionRequestDisposition.Inject : SessionRequestDisposition.NextTurn,
    options,
    createdAt: new Date("2026-01-01T00:00:00.000Z"),
  });
  return request;
}

function wireItem(view: Record<string, unknown>) {
  const wire = toWire(METHODS["turns.queue.list"].result, JSON.parse(JSON.stringify({ items: [view], nextCursor: null, depth: 0 })));
  const parsed = METHODS["turns.queue.list"].result.safeParse(wire);
  expect(parsed.success ? [] : parsed.error.issues).toEqual([]);
  return parsed.success ? (parsed.data as { items: { origin: Record<string, unknown> | null; options: Record<string, unknown> }[] }).items[0]! : null;
}

describe("the queue origin projection", () => {
  test("a user request has a null origin", () => {
    const view = queueItemView(requestWith({ keep: true }, SessionRequestKind.Message), null, "ann");
    expect(view["origin"]).toBeNull();
    expect(wireItem(view)?.origin).toBeNull();
  });

  test("a host result origin is shown typed while its storage option is hidden", () => {
    const origin = jobRequestOrigin({ id: "j_1", tool: "agent_start", state: AiJobState.Succeeded, error: null, childSessionId: "ses_child" });
    const view = queueItemView(requestWith({ [TRUSTED_ORIGIN]: originOption(origin), metadata: { trigger: "job_result" }, keep: true }), null, "ann");
    expect(view["origin"]).toEqual({ kind: "assignment_result", outcome: "done", jobId: "j_1", sessionId: "ses_child", tool: "agent_start" });
    expect(view["options"]).toEqual({ metadata: { trigger: "job_result" }, keep: true });
    expect(JSON.stringify(view)).not.toContain("trusted_origin");
    expect(wireItem(view)?.origin).toEqual({
      kind: "assignment_result",
      outcome: "done",
      job_id: "j_1",
      session_id: "ses_child",
      tool: "agent_start",
    });
  });

  test("a question origin carries no outcome and keeps its session and job", () => {
    const origin = assignmentQuestionOrigin({ id: "ses_child", agentRef: "builder" }, "j_9");
    const view = queueItemView(requestWith({ [TRUSTED_ORIGIN]: originOption(origin) }, SessionRequestKind.Message), null, "ann");
    expect(wireItem(view)?.origin).toEqual({
      kind: "assignment_question",
      outcome: null,
      job_id: "j_9",
      session_id: "ses_child",
      tool: "builder",
    });
  });

  test("a malformed storage option is exposed as no origin and stays hidden", () => {
    const view = queueItemView(requestWith({ [TRUSTED_ORIGIN]: { kind: "forged" }, keep: true }), null, "ann");
    expect(view["origin"]).toBeNull();
    expect(view["options"]).toEqual({ keep: true });
  });
});
