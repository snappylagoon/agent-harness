import { afterAll, beforeAll, describe, expect, test } from "bun:test";

import { EventType } from "@agent-harness/event-bus";

import { ANN, BOB, cleanup, startServer } from "./Support";
import type { Running } from "./Support";


let running: Running;
beforeAll(async () => {
  running = await startServer();
});
afterAll(cleanup);

const who = (caller: typeof ANN) => ({ caller, tenant: "default", scopes: ["*"] });

async function rpc<T = Record<string, unknown>>(method: string, params: Record<string, unknown> = {}, caller = ANN): Promise<T> {
  const output = await running.server.dispatch({ method, params, caller: who(caller) });
  if (!output.ok) {
    throw new Error(JSON.stringify(output.error));
  }
  return output.data as T;
}

type Item = { id: string; kind: string; title: string; session_id: string | null; session_title: string | null; session_kind: string | null; project_name: string | null; seen_at: string | null };
const list = (params: Record<string, unknown> = {}, caller = ANN) => rpc<{ items: Item[]; unseen_count: number }>("notifications.list", params, caller);

let nextAsk = 0;
async function waiting(sessionId: string): Promise<{ created: { data: Record<string, unknown> }[] }> {
  const bus = await running.host.bus();
  const start = await bus.head();
  await bus.publish({ type: EventType.TurnWaiting, source: "test", subject: sessionId, data: { session_id: sessionId, turn_id: "t1", reason: "approval", ask_id: `ask_${++nextAsk}` } });
  const deadline = Date.now() + 4000;
  for (;;) {
    const page = await bus.read([EventType.NotificationCreated], start, 100);
    const created = page.events.filter((entry) => entry.data["session_id"] === sessionId);
    if (created.length > 0 || Date.now() > deadline) {
      await Bun.sleep(100);
      return { created: (await bus.read([EventType.NotificationCreated], start, 100)).events.filter((entry) => entry.data["session_id"] === sessionId) };
    }
    await Bun.sleep(25);
  }
}

const sessionOf = async (caller = ANN): Promise<string> => (await running.host.createSession({ caller })).session.id;
const present = (clientId: string, visible: boolean, focused: string | null = null) => rpc("presence.set", { client_id: clientId, visible, focused_session_id: focused });

describe("the inbox and the OS notice", () => {
  test("a waiting approval is one inbox row and one notification.created naming the one visible client", async () => {
    const sessionId = await sessionOf();
    await present("hidden", false);
    await present("shown", true);
    const { created } = await waiting(sessionId);
    expect(created).toHaveLength(1);
    expect(created[0]!.data).toMatchObject({ kind: "approval_needed", session_id: sessionId, os_client_id: "shown" });
    const inbox = await list();
    expect(inbox.items.filter((item) => item.session_id === sessionId)).toHaveLength(1);
    expect(inbox.items.find((item) => item.session_id === sessionId)).toMatchObject({ kind: "approval_needed", title: expect.any(String), seen_at: null });
  });

  test("a client with the chat focused: no row and no OS notice, only the default sound", async () => {
    const sessionId = await sessionOf();
    await present("looking", true, sessionId);
    const { created } = await waiting(sessionId);
    expect(created).toHaveLength(1);
    expect(created[0]!.data).toMatchObject({ kind: "approval_needed", os_client_id: null, sound: "sound_default", sound_client_id: "looking" });
    expect((await list()).items.filter((item) => item.session_id === sessionId)).toHaveLength(0);
    await present("looking", true, null);
  });

  test("the inbox shows a caller only the sessions it may view", async () => {
    const sessionId = await sessionOf();
    await waiting(sessionId);
    expect((await list({}, ANN)).items.some((item) => item.session_id === sessionId)).toBe(true);
    expect((await list({}, BOB)).items.some((item) => item.session_id === sessionId)).toBe(false);
  });
});

describe("what a row says about its session", () => {
  test.each([
    ["a chat", {}, "chat"],
    ["a council", { sessionType: "council" }, "council"],
  ])("%s: the row carries the session title and kind", async (_name, extra, kind) => {
    const sessionId = (await running.host.createSession({ caller: ANN, title: "Plan the launch", ...extra })).session.id;
    await waiting(sessionId);
    const row = (await list()).items.find((item) => item.session_id === sessionId);
    expect(row).toMatchObject({ session_title: "Plan the launch", session_kind: kind, project_name: null });
  });
});

describe("seen, dismiss and settings", () => {
  test("mark_seen publishes notification.seen and clears the unseen count; dismiss removes the row", async () => {
    const bus = await running.host.bus();
    const before = await bus.head();
    const unseen = await list();
    expect(unseen.unseen_count).toBeGreaterThan(0);
    const marked = await rpc<{ marked: number }>("notifications.mark_seen", { all: true });
    expect(marked.marked).toBe(unseen.unseen_count);
    expect((await list()).unseen_count).toBe(0);
    expect((await bus.read([EventType.NotificationSeen], before, 100)).events).toHaveLength(marked.marked);
    const [row] = (await list({ include_seen: true })).items;
    expect(await rpc("notifications.dismiss", { ids: [row!.id] })).toEqual({ dismissed: 1 });
    expect((await list({ include_seen: true })).items.some((item) => item.id === row!.id)).toBe(false);
  });

  test("a client id bound to another person is refused", async () => {
    await present("bound-client", true);
    expect(await running.server.dispatch({ method: "presence.set", params: { client_id: "bound-client", visible: true }, caller: who(BOB) })).toMatchObject({ ok: false, error: { code: "presence_client_bound" } });
    running.host.removePresence("bound-client");
  });

  test.each([["neither ids nor all", {}], ["both", { ids: ["x"], all: true }]])("mark_seen with %s is invalid_params", async (_name, params) => {
    expect(await running.server.dispatch({ method: "notifications.mark_seen", params, caller: who(ANN) })).toMatchObject({ ok: false, error: { code: "invalid_params" } });
  });

  test("settings: everything on by default; a change keeps the rest and an off channel gives no row", async () => {
    const first = await rpc<{ preferences: Record<string, Record<string, boolean>> }>("notifications.settings.get");
    expect(first.preferences["approval_needed"]).toMatchObject({ inbox: true, os: true });
    const changed = await rpc<{ preferences: Record<string, Record<string, boolean>> }>("notifications.settings.set", { preferences: { approval_needed: { inbox: false, os: false, sound_default: false } } });
    expect(changed.preferences["approval_needed"]).toMatchObject({ inbox: false, os: false });
    expect(changed.preferences["turn_failed"]).toMatchObject({ inbox: true, os: true });
    const sessionId = await sessionOf();
    expect((await waiting(sessionId)).created).toHaveLength(0);
    await rpc("notifications.settings.set", { preferences: { approval_needed: { inbox: true, os: true, sound_default: true } } });
  });
});

describe("per person", () => {
  type Prefs = { preferences: Record<string, Record<string, boolean>> };
  const set = (caller: typeof ANN, preferences: Record<string, Record<string, boolean>>) => rpc<Prefs>("notifications.settings.set", { preferences }, caller);

  test("a person's preferences do not change another's delivery", async () => {
    await set(BOB, { approval_needed: { inbox: false, os: false, sound_default: false } });
    expect((await rpc<Prefs>("notifications.settings.get", {}, BOB)).preferences["approval_needed"]).toMatchObject({ inbox: false });
    expect((await rpc<Prefs>("notifications.settings.get", {}, ANN)).preferences["approval_needed"]).toMatchObject({ inbox: true });
    const annSession = await sessionOf(ANN);
    expect((await waiting(annSession)).created).toHaveLength(1);
    const bobSession = await sessionOf(BOB);
    expect((await waiting(bobSession)).created).toHaveLength(0);
    await set(BOB, { approval_needed: { inbox: true, os: true, sound_default: true } });
  });

  test("marking seen by one person leaves the other's inbox unseen", async () => {
    const sessionId = await sessionOf(ANN);
    await waiting(sessionId);
    await rpc("notifications.mark_seen", { all: true }, ANN);
    expect((await list({}, ANN)).unseen_count).toBe(0);
    const bobSession = await sessionOf(BOB);
    await waiting(bobSession);
    expect((await list({}, BOB)).unseen_count).toBeGreaterThan(0);
    await rpc("notifications.mark_seen", { all: true }, ANN);
    expect((await list({}, BOB)).unseen_count).toBeGreaterThan(0);
  });

  test("issue.assigned notifies the assignee and not the actor", async () => {
    const projectId = (await running.host.createProject({ caller: ANN, name: "Board" })).project.id;
    const bus = await running.host.bus();
    const start = await bus.head();
    const issue = await rpc<{ id: string }>("issues.create", { title: "Fix it", project_id: projectId }, ANN);
    await rpc("issues.update", { issue_id: issue.id, assignee: { kind: "person", ref: BOB.id } }, ANN);
    const deadline = Date.now() + 4000;
    while ((await list({}, BOB)).items.every((item) => item.kind !== "issue_assigned") && Date.now() < deadline) {
      await Bun.sleep(25);
    }
    expect((await list({}, BOB)).items.filter((item) => item.kind === "issue_assigned")).toHaveLength(1);
    expect((await list({}, ANN)).items.some((item) => item.kind === "issue_assigned")).toBe(false);
    const created = (await bus.read([EventType.NotificationCreated], start, 100)).events.filter((entry) => entry.data["kind"] === "issue_assigned");
    expect(created.map((entry) => entry.data["recipient_id"])).toEqual([BOB.id]);
  });
  test("turn.ended with final_answer notifies and plays sound when focused if sound_when_focused is enabled", async () => {
    const sessionId = await sessionOf(ANN);
    await present("focused-win", true, sessionId);
    const bus = await running.host.bus();
    await set(ANN, { turn_finished: { sound_when_focused: false } });
    const start1 = await bus.head();
    await bus.publish({ type: EventType.TurnEnded, source: "test", subject: sessionId, data: { session_id: sessionId, turn_id: "t-done-1", state: "final_answer", outcome: "final_answer" } });
    await Bun.sleep(200);
    expect((await bus.read([EventType.NotificationCreated], start1, 100)).events.filter((e) => e.data["session_id"] === sessionId)).toHaveLength(0);

    await set(ANN, { turn_finished: { sound_default: true, sound_when_focused: true } });
    const start2 = await bus.head();
    await bus.publish({ type: EventType.TurnEnded, source: "test", subject: sessionId, data: { session_id: sessionId, turn_id: "t-done-2", state: "final_answer", outcome: "final_answer" } });
    const deadline = Date.now() + 4000;
    let created: { data: Record<string, unknown> }[] = [];
    while (Date.now() < deadline) {
      created = (await bus.read([EventType.NotificationCreated], start2, 100)).events.filter((e) => e.data["session_id"] === sessionId);
      if (created.length > 0) break;
      await Bun.sleep(25);
    }
    expect(created).toHaveLength(1);
    expect(created[0]!.data).toMatchObject({ kind: "turn_finished", session_id: sessionId, os_client_id: null, sound: "sound_default", sound_client_id: "focused-win" });
    await set(ANN, { turn_finished: { sound_when_focused: false } });
    await present("focused-win", true, null);
  });
});
