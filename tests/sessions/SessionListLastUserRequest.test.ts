import { describe, expect, mock, test } from "bun:test";

import { AiCallerKind, TurnTrigger } from "@agent-harness/core";
import { AiRole, aiMessageFromText } from "@agent-harness/core/Messages";
import {
  ASSIGNMENT_FOLLOW_UP,
  DELEGATE_FOLLOW_UP,
  SessionRequestKind,
  TRUSTED_ORIGIN,
  newSessionRequest,
  type Session,
  type SessionRequest,
} from "@agent-harness/sessions";
import { TRUSTED_WAKE_METADATA } from "@agent-harness/sessions/services";
import { listAllSessions, listSessions } from "@agent-harness/sessions/services/Sessions";
import { seedSession } from "../db/support";
import { ScriptedGenerator, ann, answer } from "./SubAgentSupport";
import { freshEnv } from "./ServicesCSupport";

type World = Awaited<ReturnType<typeof freshEnv>>;

const world = async (): Promise<World> => await freshEnv(new ScriptedGenerator(answer("x")));

async function chat(w: World, init: Partial<Session> = {}): Promise<Session> {
  const { session } = await seedSession(w.uow, { ownerId: "ann", ...init });
  await w.uow.commit();
  return session;
}

function request(sessionId: string, seq: number, at: Date, init: Partial<SessionRequest> = {}): SessionRequest {
  return newSessionRequest({
    sessionId,
    seq,
    content: aiMessageFromText(AiRole.USER, `message ${seq}`, { id: `m-${sessionId}-${seq}` }),
    authorId: "ann",
    createdAt: at,
    ...init,
  });
}

async function add(w: World, ...requests: SessionRequest[]): Promise<void> {
  for (const one of requests) {
    await w.uow.requests.add(one);
  }
  await w.uow.commit();
}

const at = (minute: number): Date => new Date(Date.UTC(2026, 0, 1, 12, minute, 0));

const listers = [
  { name: "listSessions", list: (w: World, topLevel: boolean | null = null) => listSessions(w.env, { caller: ann, topLevel }) },
  { name: "listAllSessions", list: (w: World, topLevel: boolean | null = null) => listAllSessions(w.env, { caller: ann, topLevel }) },
] as const;

describe("the session list's lastUserRequestAt", () => {
  test.each(listers)("$name: the newest user message request of each top-level session, null for none and for a child", async ({ list }) => {
    const w = await world();
    const first = w.session;
    const second = await chat(w);
    const child = await chat(w, { parentSessionId: first.id });
    await add(
      w,
      request(first.id, 1, at(1)),
      request(first.id, 2, at(3)),
      request(second.id, 1, at(2)),
      request(child.id, 1, at(4)),
    );
    const items = (await list(w)).items;
    const stamp = (id: string): string | null => items.find((item) => item.id === id)?.lastUserRequestAt?.toISOString() ?? null;
    expect(stamp(first.id)).toBe(at(3).toISOString());
    expect(stamp(second.id)).toBe(at(2).toISOString());
    expect(stamp(child.id)).toBeNull();
    expect((await list(w, true)).items.find((item) => item.id === child.id)).toBeUndefined();
    const empty = await chat(w);
    expect((await list(w)).items.find((item) => item.id === empty.id)).toMatchObject({ lastUserRequestAt: null });
    const steered = await chat(w);
    await add(w, request(steered.id, 1, at(5), { kind: SessionRequestKind.Steer }));
    expect((await list(w)).items.find((item) => item.id === steered.id)?.lastUserRequestAt?.toISOString()).toBe(at(5).toISOString());
  });

  test.each(listers)("$name: a job result, delegate message, automated input and answer do not count", async ({ list }) => {
    const w = await world();
    const excluded: readonly { readonly name: string; readonly change: Partial<SessionRequest> }[] = [
      { name: "a job result with a user caller", change: { options: { metadata: { trigger: TurnTrigger.JobResult } } } },
      { name: "a host-authored queue update", change: { options: { [TRUSTED_ORIGIN]: { kind: "background_result", outcome: "done", job_id: "j_1", session_id: null, tool: "bash" } } } },
      { name: "an assignment follow-up", change: { options: { [ASSIGNMENT_FOLLOW_UP]: true } } },
      { name: "a legacy delegate follow-up", change: { options: { [DELEGATE_FOLLOW_UP]: true } } },
      { name: "an automated wake metadata", change: { options: { metadata: { [TRUSTED_WAKE_METADATA]: "{}" } } } },
      { name: "a service-authored message", change: { authorKind: AiCallerKind.Service } },
      { name: "a service-authored automated wake", change: { authorKind: AiCallerKind.Service, options: { metadata: { [TRUSTED_WAKE_METADATA]: "{}" } } } },
      { name: "an answer", change: { kind: SessionRequestKind.Answer } },
    ];
    const cases = [];
    for (const [index, one] of excluded.entries()) {
      const session = await chat(w);
      const earlier = at(index * 2);
      await add(w, request(session.id, 1, earlier), request(session.id, 2, at(index * 2 + 1), one.change));
      cases.push({ name: one.name, sessionId: session.id, expected: earlier.toISOString() });
    }
    const items = (await list(w)).items;
    for (const one of cases) {
      const found = items.find((item) => item.id === one.sessionId);
      expect({ name: one.name, value: found?.lastUserRequestAt?.toISOString() ?? null }).toEqual({ name: one.name, value: one.expected });
    }
  });

  test("the list reads every top-level session's timestamp in one request repository call", async () => {
    const w = await world();
    const second = await chat(w);
    const requests = w.env.uow.requests;
    const lookup = mock(requests.lastUserRequestAt.bind(requests));
    const counted = new Proxy(requests, {
      get: (target, key) => key === "lastUserRequestAt" ? lookup : Reflect.get(target, key),
    });
    const uow = new Proxy(w.env.uow, {
      get: (target, key) => key === "requests" ? counted : Reflect.get(target, key),
    });
    await listSessions({ ...w.env, uow }, { caller: ann });
    expect(lookup).toHaveBeenCalledTimes(1);
    expect(new Set(lookup.mock.calls[0]?.[0])).toEqual(new Set([w.session.id, second.id]));
  });
});
