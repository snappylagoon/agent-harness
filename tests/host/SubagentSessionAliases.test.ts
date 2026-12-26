import { expect, test } from "bun:test";
import { AiCallerSchema } from "@agent-harness/core/Caller";
import { createVisibility, OwnerOnly } from "@agent-harness/sessions/Access";
import type { SessionEnv } from "@agent-harness/sessions/services";
import { listDelegateSessionsOf, listSubagentSessionsOf } from "../../packages/host/src/methods/Sessions";
import type { MethodsContext } from "../../packages/host/src/methods/Context";

const caller = AiCallerSchema.parse({ id: "reader" });
class NoVisibility extends OwnerOnly {
  override visibility() { return createVisibility(); }
}
const env: Pick<SessionEnv, "access"> = { access: new NoVisibility() };
const ctx = { withReadEnv: async (work) => work(env as SessionEnv) } as MethodsContext;

for (const [name, list] of [["subagents", listSubagentSessionsOf], ["legacy delegates", listDelegateSessionsOf]] as const) {
  test(`${name}: a reader with no visibility receives no project rows`, async () => {
    expect(await list(ctx, { caller, projectId: "project" })).toEqual([]);
  });
  test.each([{}, { projectId: "project", sessionId: "session" }])(`${name}: invalid scope %j is rejected`, async (scope) => {
    await expect(list(ctx, { caller, ...scope })).rejects.toThrow("give exactly one of session_id and project_id");
  });
}
