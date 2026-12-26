import { expect, test } from "bun:test";

import { handleRest } from "@agent-harness/api/Rest";
import { createDispatcher } from "@agent-harness/api";
import type { ApiCaller } from "@agent-harness/api";
import { fromWire, HARNESS_PREFIX, Scope, SubagentSession, WireErrorCode } from "@agent-harness/protocol";
import type { IHost } from "@agent-harness/host";

import { sample } from "../protocol/Sample";

const caller: ApiCaller = { caller: { id: "ann", name: null, kind: "user" }, tenant: "default", scopes: [Scope.SessionsRead] };
const row = SubagentSession.parse(sample(SubagentSession));

for (const method of ["sessions.subagents", "sessions.delegates"] as const) {
  test.each([{ session_id: "ses_1" }, { project_id: "prj_1" }])(`${method} passes scope and caller to the host: %j`, async (params) => {
    const calls: unknown[] = [];
    const host = { tenant: "default", listSubagentSessions: async (input: unknown) => { calls.push(input); return [fromWire(SubagentSession, row)]; } } as unknown as IHost;
    const output = await createDispatcher(host)({ method, params, caller });
    expect(output).toEqual({ ok: true, status: 200, data: { items: [row], next_cursor: null } });
    expect(calls).toEqual([{ caller: caller.caller, sessionId: "session_id" in params ? params.session_id : undefined, projectId: "project_id" in params ? params.project_id : undefined }]);
  });

  test(`${method} denies a caller without session read access before calling the host`, async () => {
    let called = false;
    const host = { tenant: "default", listSubagentSessions: async () => { called = true; return []; } } as unknown as IHost;
    const output = await createDispatcher(host)({ method, params: { session_id: "ses_1" }, caller: { ...caller, scopes: [] } });
    expect(output).toMatchObject({ ok: false, status: 403, error: { code: WireErrorCode.ForbiddenScope } });
    expect(called).toBe(false);
  });
}

test.each(["subagents", "delegates"])("GET /%s uses the list binding without a database", async (name) => {
  const host = {
    tenant: "default",
    authenticate: async () => ({ ok: true, ...caller }),
    listSubagentSessions: async () => [fromWire(SubagentSession, row)],
  } as unknown as IHost;
  const response = await handleRest(new Request(`http://host.test${HARNESS_PREFIX}/${name}?session_id=ses_1`, { headers: { authorization: "Bearer tok" } }), {
    host, dispatch: createDispatcher(host), options: { jsonBytes: 1024, uploadBytes: 1024, corsOrigins: [] }, closing: () => false, peer: () => null,
  });
  expect(response.status).toBe(200);
  expect(await response.json()).toMatchObject({ ok: true, data: { items: [row], next_cursor: null } });
});

test("host drain exposes canonical and legacy cancellation counts", async () => {
  const host = {
    tenant: "default",
    hostDrain: async () => ({ draining: true, turnsEnded: 0, turnsWaiting: 0, turnsCancelled: 0, delegatesCancelled: 2, jobsCancelled: 0, turnsRunning: 0, timedOut: false, restarting: false, errors: [] }),
  } as unknown as IHost;
  const output = await createDispatcher(host)({ method: "host.drain", caller: { ...caller, scopes: [Scope.AdminOperator] } });
  expect(output).toMatchObject({ ok: true, data: { subagents_cancelled: 2, delegates_cancelled: 2 } });
});
