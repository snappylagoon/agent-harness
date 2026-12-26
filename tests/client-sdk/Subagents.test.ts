import { expect, test } from "bun:test";

import { AssignmentResult, AssignmentResultStatus, SubagentSession, createClient, parseAssignmentResults } from "@agent-harness/client-sdk";
import { HARNESS_PREFIX } from "@agent-harness/protocol";

import { envelope, stubFetch } from "./Stubs";

for (const name of ["subagents", "delegates"] as const) {
  test.each([
    { params: { sessionId: "ses_1" }, query: "session_id=ses_1" },
    { params: { projectId: "prj_1" }, query: "project_id=prj_1" },
  ])(`sessions.${name} sends $query and returns camelCase rows`, async ({ params, query }) => {
    const stub = stubFetch(() => envelope({ items: [{ id: "ses_2", parent_session_id: "ses_1", agent_state: "done", agent_state_cause: null, task: "check logs" }], next_cursor: null }));
    const client = createClient({ baseUrl: "http://host.test", token: "tok", fetch: stub.fetch });
    try {
      expect(await client.sessions[name](params)).toMatchObject({ items: [{ parentSessionId: "ses_1", agentState: "done", agentStateCause: null, task: "check logs" }], nextCursor: null });
      expect(stub.seen[0]!.method).toBe("GET");
      expect(stub.seen[0]!.url.pathname).toBe(`${HARNESS_PREFIX}/${name}`);
      expect(stub.seen[0]!.url.searchParams.toString()).toBe(query);
    } finally {
      await client.close();
    }
  });
}

test("the SDK exposes canonical result and session schemas", () => {
  const parsed = parseAssignmentResults('<assignment_result job="job_1" status="done">\nagent_start done\nready\n</assignment_result>');
  expect(AssignmentResult.parse(parsed.results[0]).status).toBe(AssignmentResultStatus.enum.done);
  expect(SubagentSession.shape.task.parse("check logs")).toBe("check logs");
});
