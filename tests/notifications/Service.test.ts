import { describe, expect, test } from "bun:test";
import { NotificationKind } from "@agent-harness/agent";
import { EventType } from "@agent-harness/event-bus";
import { defaultPreferences, NotificationService, memoryPreferences, normalizePreferences } from "@agent-harness/notifications";
import { ended, published, RecordingChannel, setup, waiting } from "./Support";

describe("the notification service", () => {
  test("a consumer that fell below the floor reports the lost range", async () => {
    const { bus, repository, service } = setup();
    for (let i = 0; i < 5; i += 1) {
      await bus.publish({ type: "x.n", source: "host", subject: null, data: {} });
    }
    await bus.consumerStore.saveOffset("notifications", 1);
    bus.trimTo(4);
    const handle = await service.start();
    await handle.settled();
    await service.gapReported();
    await service.stop();
    expect([...repository.rows.values()].map((row) => [row.id, row.kind, row.sessionId, row.subject])).toEqual([["ntf_gap_notifications_2", NotificationKind.EventsLost, null, "2..3"]]);
    expect((await published(bus)).map((event) => event.type)).toEqual([EventType.NotificationCreated]);
    const again = await service.start();
    await again.settled();
    await service.stop();
    expect(repository.rows.size).toBe(1);
  });

  test("through the bus: one inbox row and one created event with ids only", async () => {
    const { bus, repository, service } = setup();
    service.presence.set("p1", { clientId: "w1", visible: true, focusedSessionId: null });
    const handle = await service.start();
    await bus.publish({ type: EventType.TurnWaiting, source: "host", subject: "s1", data: { session_id: "s1", turn_id: "t1", reason: "approval", ask_id: "a1", text: "secret" } });
    await handle.settled();
    await service.stop();
    expect([...repository.rows.values()].map((row) => [row.kind, row.sessionId, row.subject])).toEqual([[NotificationKind.ApprovalNeeded, "s1", "a1"]]);
    const events = await published(bus);
    expect(events.map((event) => event.type)).toEqual([EventType.NotificationCreated]);
    const id = [...repository.rows.keys()][0];
    expect(events[0]?.subject).toBe(id);
    expect(events[0]?.data).toEqual({ notification_id: id, kind: NotificationKind.ApprovalNeeded, session_id: "s1", os_client_id: "w1" });
  });

  test("a replayed event id creates and delivers nothing twice", async () => {
    const hook = new RecordingChannel();
    const { bus, repository, service } = setup({ channels: [hook] });
    const event = waiting("approval", "a1", "s1", "evX");
    await service.handleEvent(event);
    await service.handleEvent(event);
    expect(repository.rows.size).toBe(1);
    expect(hook.delivered).toHaveLength(1);
    expect(await published(bus)).toHaveLength(1);
  });

  test("a replay of an event that left no row (inbox off, webhook channel on) delivers once", async () => {
    const hook = new RecordingChannel();
    const preferences = memoryPreferences({ [NotificationKind.ApprovalNeeded]: { inbox: false, os: false } });
    const { service } = setup({ channels: [hook], preferences });
    for (const id of ["evA", "evA", "evB"]) {
      await service.handleEvent(waiting("approval", `a-${id}`, "s1", id));
    }
    expect(hook.delivered.map((n) => n.id)).toEqual(["ntf_evA", "ntf_evB"]);
  });

  test("a new service over the same store still finds the row of a handled event", async () => {
    const hook = new RecordingChannel();
    const first = setup({ channels: [hook] });
    await first.service.handleEvent(waiting("approval", "a1", "s1", "evR"));
    const again = new NotificationService({ bus: first.bus, repository: first.repository, channels: [hook] });
    await again.handleEvent(waiting("approval", "a1", "s1", "evR"));
    expect(first.repository.rows.size).toBe(1);
    expect(hook.delivered).toHaveLength(1);
  });

  test("an unseen (kind, subject) is not created again, a seen one is", async () => {
    const { repository, service } = setup();
    await service.handleEvent(waiting("approval", "a1"));
    await service.handleEvent(waiting("approval", "a1"));
    expect(repository.rows.size).toBe(1);
    await service.markSeen(null);
    await service.handleEvent(waiting("approval", "a1"));
    expect(repository.rows.size).toBe(2);
  });

  test("a burst of finished turns inside the window is one, outside it another; approvals are never coalesced", async () => {
    const { repository, service, clock } = setup();
    await service.handleEvent(ended("completed", "d1"));
    clock.ms += 1000;
    await service.handleEvent(ended("completed", "d2"));
    expect(repository.rows.size).toBe(1);
    clock.ms += 5000;
    await service.handleEvent(ended("completed", "d3"));
    expect(repository.rows.size).toBe(2);
    await service.handleEvent(waiting("approval", "a1"));
    await service.handleEvent(waiting("approval", "a2"));
    expect(repository.rows.size).toBe(4);
  });

  test("a client with that session focused suppresses it; another session does not", async () => {
    const { repository, service } = setup();
    service.presence.set("p1", { clientId: "w1", visible: true, focusedSessionId: "s1" });
    await service.handleEvent(waiting("approval", "a1", "s1"));
    expect(repository.rows.size).toBe(0);
    await service.handleEvent(waiting("approval", "a2", "s2"));
    expect(repository.rows.size).toBe(1);
  });

  const preferenceCases = [
    ["a kind off everywhere", { [NotificationKind.ApprovalNeeded]: { inbox: false, os: false, webhook: false } }, 0, 0, null],
    ["inbox off for the kind", { [NotificationKind.ApprovalNeeded]: { inbox: false } }, 0, 1, "w1"],
    ["os off for the kind", { [NotificationKind.ApprovalNeeded]: { os: false } }, 1, 1, null],
    ["webhook off for the kind", { [NotificationKind.ApprovalNeeded]: { webhook: false } }, 1, 0, "w1"],
    ["another kind off changes nothing", { [NotificationKind.TurnFinished]: { inbox: false } }, 1, 1, "w1"],
  ] as const;
  test.each(preferenceCases)("preferences: %s", async (_name, stored, rows, hooks, osClient) => {
    const hook = new RecordingChannel();
    const { bus, repository, service } = setup({ channels: [hook], preferences: memoryPreferences(stored) });
    service.presence.set("p1", { clientId: "w1", visible: true, focusedSessionId: null });
    await service.handleEvent(waiting("approval", "a1"));
    expect(repository.rows.size).toBe(rows);
    expect(hook.delivered).toHaveLength(hooks);
    const events = await published(bus);
    expect(events.length === 0 ? null : events[0]?.data["os_client_id"]).toBe(rows + hooks === 0 ? null : osClient);
  });

  test("preferences default to all on and ignore junk", () => {
    expect(normalizePreferences(null)).toEqual(defaultPreferences());
    expect(normalizePreferences({ turn_failed: { os: false, inbox: "no" }, nope: 1 }).turn_failed).toEqual({ inbox: true, os: false, webhook: true });
  });

  test("mark seen and dismiss put notification.seen on the bus once per row, ids only", async () => {
    const { bus, repository, service } = setup();
    await service.handleEvent(waiting("approval", "a1"));
    await service.handleEvent(waiting("question", "q1"));
    const [first, second] = [...repository.rows.keys()];
    expect(await service.markSeen([first as string])).toHaveLength(1);
    expect(await service.markSeen([first as string])).toHaveLength(0);
    expect(await service.dismiss(second as string)).not.toBeNull();
    expect(await service.inbox.unseenCount()).toBe(0);
    const seen = (await published(bus)).filter((event) => event.type === EventType.NotificationSeen);
    expect(seen.map((event) => event.data)).toEqual([
      { notification_id: first, kind: NotificationKind.ApprovalNeeded, session_id: "s1" },
      { notification_id: second, kind: NotificationKind.QuestionWaiting, session_id: "s1" },
    ]);
  });
});
